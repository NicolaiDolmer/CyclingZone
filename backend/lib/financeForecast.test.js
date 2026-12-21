import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeFinanceForecast,
  computeMultiSeasonForecast,
  FORECAST_THRESHOLDS, forecastRoster } from "./financeForecast.ts";
import { computeFrozenSalary } from "./contractSeed.js";
import {
  SALARY_RATE_PRODUCTION,
  UPKEEP_PER_RACE_DAY_BY_DIVISION,
  UPKEEP_REFERENCE_RACE_DAYS_BY_DIVISION,
} from "./economyConstants.js";

// 4 manager-arketyper fra spec'en (07g · verification path).
const ARCHETYPES = {
  // Sund: stabil sponsor, lille gæld, præmie-tjenende roster.
  healthy: {
    team: { id: "t1", division: 2, balance: 850_000, sponsor_income: 240_000 },
    boardModifier: 1.0,
    riders: Array.from({ length: 18 }, () => ({
      salary: 8_000,
      prize_earnings_bonus: 6_000,
    })),
    activeLoans: [],
    totalDebt: 0,
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  },
  // Marginal: forecast-net ligger i gul-zone, gæld halv-vejs.
  marginal: {
    team: { id: "t2", division: 3, balance: 100_000, sponsor_income: 240_000 },
    boardModifier: 0.9,
    riders: Array.from({ length: 14 }, () => ({
      salary: 16_000,
      prize_earnings_bonus: 1_500,
    })),
    activeLoans: [{ amount_remaining: 200_000, interest_rate: 0.10 }],
    totalDebt: 350_000,
    debtCeiling: 600_000,
    currentSeasonNumber: 1,
  },
  // Gæld-stor: tæt på ceiling, men net stadig positiv.
  debtHeavy: {
    team: { id: "t3", division: 1, balance: 50_000, sponsor_income: 240_000 },
    boardModifier: 1.0,
    riders: Array.from({ length: 22 }, () => ({
      salary: 8_500,
      prize_earnings_bonus: 7_000,
    })),
    activeLoans: [{ amount_remaining: 1_000_000, interest_rate: 0.10 }],
    totalDebt: 1_050_000,
    debtCeiling: 1_200_000,
    currentSeasonNumber: 1,
  },
  // Konkurs-tæt: net stærkt negativ, gæld næsten på loftet.
  nearBankrupt: {
    team: { id: "t4", division: 3, balance: -80_000, sponsor_income: 240_000 },
    boardModifier: 0.8,
    riders: Array.from({ length: 12 }, () => ({
      salary: 22_000,
      prize_earnings_bonus: 800,
    })),
    activeLoans: [{ amount_remaining: 500_000, interest_rate: 0.10 }],
    totalDebt: 550_000,
    debtCeiling: 600_000,
    currentSeasonNumber: 1,
  },
};

test("computeFinanceForecast: sund manager → grøn", () => {
  const result = computeFinanceForecast(ARCHETYPES.healthy);
  assert.equal(result.risk_tier, "green");
  assert.equal(result.warnings.length, 0);
  assert.equal(result.projected_sponsor, 240_000);
  assert.equal(result.projected_prize, 18 * 6_000);
  assert.equal(result.projected_salary, -(18 * 8_000));
  assert.equal(result.projected_loan_interest, 0);
  // #3236: D2-upkeep er nu med — target-sæson er 2, så ikke deferred. Satser halveret 23/8 (S3): D2 = 70K.
  assert.equal(result.projected_upkeep, -70_000);
  assert.equal(result.projected_facility_upkeep, 0, "ingen faciliteter i archetype");
  assert.equal(result.projected_staff_salary, 0, "ingen staff i archetype");
  assert.equal(result.projected_academy_drift, 0, "ingen akademi-ryttere i archetype");
  // net = 240_000 + 108_000 - 144_000 - 70_000(upkeep D2) = 134_000 → ≥ 50K og debt 0/900K=0 → grøn.
  assert.equal(result.projected_net, 134_000);
  assert.ok(result.confidence_low < result.projected_net);
  assert.ok(result.confidence_high > result.projected_net);
});

test("computeFinanceForecast: marginal manager → gul", () => {
  const result = computeFinanceForecast(ARCHETYPES.marginal);
  // sponsor = 240K × 0.9 = 216K, prize = 14×1500 = 21K, salary = -224K,
  // upkeep D3 = -40K (#3236). #4023: rente (-20K) er non-cash og indgår IKKE
  // i nettoet — den vises kun via projected_loan_interest.
  // net = 216_000 + 21_000 - 224_000 - 20_000 = -7_000 → i [-50K, 50K] → gul.
  assert.equal(result.projected_net, -7_000);
  assert.equal(result.projected_loan_interest, -20_000);
  assert.equal(result.risk_tier, "yellow");
  // debt-ratio = 350K/600K = 0.583 → > 50% giver "debt_growing" warning.
  const debtWarn = result.warnings.find((w) => w.code === "debt_growing");
  assert.ok(debtWarn, "skal have debt_growing warning");
  // Negativ net giver negative_net warning.
  const negWarn = result.warnings.find((w) => w.code === "negative_net");
  assert.ok(negWarn, "skal have negative_net warning");
});

test("computeFinanceForecast: gæld-stor manager → rød (debt > 80%)", () => {
  const result = computeFinanceForecast(ARCHETYPES.debtHeavy);
  // debt 1.05M / 1.2M = 87.5% → rød uanset net.
  assert.equal(result.risk_tier, "red");
  const debtWarn = result.warnings.find((w) => w.code === "debt_near_ceiling");
  assert.ok(debtWarn, "skal have debt_near_ceiling warning");
});

test("computeFinanceForecast: konkurs-tæt manager → rød (net + trend)", () => {
  const result = computeFinanceForecast(ARCHETYPES.nearBankrupt);
  // sponsor = 240K × 0.8 = 192K, prize = 12 × 800 = 9.6K, salary = -264K,
  // upkeep D3 = -40K (#3236). #4023: rente (-50K) er non-cash, udenfor nettoet.
  // net = 192_000 + 9_600 - 264_000 - 20_000 = -82_400.
  assert.equal(result.projected_net, -82_400);
  assert.equal(result.projected_loan_interest, -50_000);
  assert.equal(result.risk_tier, "red");
  // Trend består stadig (upkeep gør underskuddet endnu større, ikke mindre).
  const trendWarn = result.warnings.find((w) => w.code === "debt_trend");
  assert.ok(trendWarn, "skal have debt_trend warning");
});

test("computeFinanceForecast (#4023): lånerente er non-cash — projected_net er UÆNDRET af aktive lån, men projected_loan_interest viser stadig beløbet", () => {
  const withoutLoan = computeFinanceForecast({
    team: { division: 2, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  });
  const withLoan = computeFinanceForecast({
    team: { division: 2, sponsor_income: 240_000 },
    riders: [],
    activeLoans: [{ amount_remaining: 300_000, interest_rate: 0.1 }],
    totalDebt: 300_000,
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  });
  // Selv om lånet påfører 30.000 i rente, er nettoet identisk — renten
  // kapitaliseres ind i gælden (loanEngine.processLoanInterest), den
  // debiterer aldrig teams.balance.
  assert.equal(withLoan.projected_net, withoutLoan.projected_net);
  assert.equal(withLoan.projected_loan_interest, -30_000);
});

test("computeFinanceForecast: tomt input giver default grøn med 0-net", () => {
  const result = computeFinanceForecast({});
  assert.equal(result.projected_sponsor, 240_000);
  assert.equal(result.projected_prize, 0);
  assert.equal(result.projected_salary, 0);
  assert.equal(result.projected_net, 240_000);
  assert.equal(result.risk_tier, "green");
});

test("computeFinanceForecast: pullout-factor reducerer sponsor", () => {
  const result = computeFinanceForecast({
    team: { sponsor_income: 240_000 },
    boardModifier: 1.0,
    pulloutFactor: 0.9,
    riders: [],
    debtCeiling: 900_000,
  });
  assert.equal(result.projected_sponsor, 216_000);
});

test("computeFinanceForecast: sæson 2 forecast bruger variabel sponsor fra standings", () => {
  const result = computeFinanceForecast({
    team: { id: "team-2", sponsor_income: 240_000 },
    currentSeasonNumber: 1,
    lastSeasonStandings: [
      { team_id: "team-1", division: 3, total_points: 180, rank_in_division: 1 },
      { team_id: "team-2", division: 3, total_points: 120, rank_in_division: 2 },
      { team_id: "team-3", division: 3, total_points: 60, rank_in_division: 3 },
    ],
    riders: [],
    debtCeiling: 900_000,
  });

  // team-2 i division 3 → base 340k + variabel 75k = 415k (#1441 A6: D3 260k→340k; ikke flad 2,5M).
  assert.equal(result.projected_sponsor, 415_000);
  assert.equal(result.inputs.sponsor_mode, "variable");
  assert.equal(result.inputs.sponsor_variable, 75_000);
  assert.equal(result.inputs.sponsor_breakdown.last_season_rank, 2);
});

test("computeFinanceForecast: lønbyrde > sponsor giver advarsel", () => {
  const result = computeFinanceForecast({
    team: { sponsor_income: 240_000 },
    riders: Array.from({ length: 20 }, () => ({
      salary: 15_000,
      prize_earnings_bonus: 8_000,
    })),
    debtCeiling: 900_000,
  });
  // Salary 300K > sponsor 240K → warning.
  const warn = result.warnings.find((w) => w.code === "salary_exceeds_sponsor");
  assert.ok(warn, "skal have salary_exceeds_sponsor warning");
});

test("computeFinanceForecast: risk-tier-grænser matcher spec'en", () => {
  // Net præcis på +50K + 0% debt → grøn (≥ 50K-grænse).
  const greenEdge = computeFinanceForecast({
    team: { sponsor_income: 100_000 },
    riders: [{ salary: 50_000, prize_earnings_bonus: 0 }],
    debtCeiling: 900_000,
  });
  assert.equal(greenEdge.projected_net, 50_000);
  assert.equal(greenEdge.risk_tier, "green");

  // Net 49.999 → gul.
  const yellowEdge = computeFinanceForecast({
    team: { sponsor_income: 100_000 },
    riders: [{ salary: 50_001, prize_earnings_bonus: 0 }],
    debtCeiling: 900_000,
  });
  assert.equal(yellowEdge.projected_net, 49_999);
  assert.equal(yellowEdge.risk_tier, "yellow");

  // Debt = 80% præcist → gul (kun > 80% giver rød).
  const debt80 = computeFinanceForecast({
    team: { sponsor_income: 240_000 },
    riders: [],
    totalDebt: 720_000,
    debtCeiling: 900_000,
  });
  assert.equal(debt80.inputs.debt_ratio, 0.8);
  assert.equal(debt80.risk_tier, "yellow");

  // Debt = 80.0001% → rød.
  const debt80Plus = computeFinanceForecast({
    team: { sponsor_income: 240_000 },
    riders: [],
    totalDebt: 720_001,
    debtCeiling: 900_000,
  });
  assert.equal(debt80Plus.risk_tier, "red");
});

// ─── #3236 · Forecast medregner upkeep + facilitets-/stab-udgifter + akademi ──
// (økonomi-audit #3198, fund #1: forecastet medregnede tidligere KUN
// sponsor+præmie−løn−lånerente — 51-55% af nettoet var umodelleret for hold
// med facilitets-/akademi-investering).

test("computeFinanceForecast (#3236): hold uden faciliteter/staff/akademi → alle 4 nye felter er 0", () => {
  const result = computeFinanceForecast({
    team: { division: 4, sponsor_income: 240_000 }, // D4: upkeep = 0
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  });
  assert.equal(result.projected_upkeep, 0);
  assert.equal(result.projected_facility_upkeep, 0);
  assert.equal(result.projected_staff_salary, 0);
  assert.equal(result.projected_academy_drift, 0);
});

test("computeFinanceForecast (#3236): upkeep er division-skaleret og trækkes fra net", () => {
  const d1 = computeFinanceForecast({
    team: { division: 1, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  });
  const d3 = computeFinanceForecast({
    team: { division: 3, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  });
  // UPKEEP_BY_DIVISION: D1=220K, D3=20K (economyConstants.js, halveret 23/8 S3).
  assert.equal(d1.projected_upkeep, -220_000);
  assert.equal(d3.projected_upkeep, -20_000);
  assert.equal(d1.projected_net, 240_000 - 220_000);
  assert.equal(d3.projected_net, 240_000 - 20_000);
});

test("computeFinanceForecast (#4385): upkeep_per_race_day on = sats × løbsdage, intet ved sæsonstart", () => {
  const base = { team: { division: 1, sponsor_income: 240_000 }, riders: [], debtCeiling: 900_000, currentSeasonNumber: 3 };
  const off = computeFinanceForecast(base);
  const on = computeFinanceForecast({ ...base, upkeepPerRaceDay: true });
  const rate = UPKEEP_PER_RACE_DAY_BY_DIVISION[1];
  const days = UPKEEP_REFERENCE_RACE_DAYS_BY_DIVISION[1];

  assert.equal(off.inputs.upkeep_model, "season_start");
  assert.equal(off.projected_upkeep_at_season_start, off.projected_upkeep, "off: hele upkeep ved sæsonstart");
  assert.equal(on.inputs.upkeep_model, "per_race_day");
  assert.equal(on.projected_upkeep, -(rate * days));
  assert.equal(on.projected_upkeep_at_season_start, 0, "on: intet trækkes ved sæsonstart");
  assert.equal(on.inputs.upkeep_per_race_day, rate);
  assert.equal(on.inputs.upkeep_race_days, days);
  // Samme sæsonsum spredt ud (afrunding af satsen giver en lille afvigelse)
  assert.ok(Math.abs(on.projected_upkeep - off.projected_upkeep) <= days / 2);
  assert.equal(on.projected_net - off.projected_net, on.projected_upkeep - off.projected_upkeep);

  // Eksplicit antal resterende løbsdage vinder over reference-antallet.
  const partial = computeFinanceForecast({ ...base, upkeepPerRaceDay: true, upkeepRaceDays: 10 });
  assert.equal(partial.projected_upkeep, -(rate * 10));
  // D4 er gratis uanset model.
  const d4 = computeFinanceForecast({ ...base, team: { division: 4, sponsor_income: 0 }, upkeepPerRaceDay: true });
  assert.equal(d4.projected_upkeep, 0);
});

test("computeMultiSeasonForecast (#4385): upkeep-modellen følger med over hele horisonten", () => {
  const multi = computeMultiSeasonForecast({
    team: { division: 2, balance: 0, sponsor_income: 240_000 },
    riders: [],
    currentSeasonNumber: 3,
    seasonsAhead: 2,
    upkeepPerRaceDay: true,
  });
  for (const f of multi.forecasts) {
    assert.equal(f.inputs.upkeep_model, "per_race_day");
    assert.equal(f.projected_upkeep_at_season_start, 0);
  }
});

test("computeFinanceForecast (#3236): upkeep udskydes i sæson 1 (før første løb, #1678)", () => {
  // targetSeasonNumber=1 (currentSeasonNumber udeladt, targetSeasonNumber sat direkte).
  const season1 = computeFinanceForecast({
    team: { division: 1, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    targetSeasonNumber: 1,
  });
  assert.equal(season1.projected_upkeep, 0, "sæson 1-upkeep er deferred");
  assert.equal(season1.inputs.upkeep_deferred, true);

  const season2 = computeFinanceForecast({
    team: { division: 1, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    targetSeasonNumber: 2,
  });
  assert.equal(season2.projected_upkeep, -220_000, "sæson 2+ opkræver upkeep normalt");
  assert.equal(season2.inputs.upkeep_deferred, false);
});

test("computeFinanceForecast (#3236): facilitets-upkeep summerer tier-upkeep over spor", () => {
  const result = computeFinanceForecast({
    team: { division: 4, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    facilityTracks: [{ track: "training", tier: 2 }, { track: "medical", tier: 1 }],
    facilitiesEnabled: true,
  });
  // Matcher facilityEngine.test.js: tier 2 (3_500) + tier 1 (1_500) = 5_000.
  assert.equal(result.projected_facility_upkeep, -5_000);
  assert.equal(result.inputs.facility_track_count, 2);
});

test("computeFinanceForecast (#3236): staff-løn summerer aktive lønninger", () => {
  const result = computeFinanceForecast({
    team: { division: 4, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    activeStaffSalaries: [{ salary: 12_000 }, { salary: 8_000 }],
    facilitiesEnabled: true,
  });
  assert.equal(result.projected_staff_salary, -20_000);
  assert.equal(result.inputs.active_staff_count, 2);
});

test("computeFinanceForecast (#3236): facilitets-upkeep + staff-løn gates på facilitiesEnabled=false", () => {
  const result = computeFinanceForecast({
    team: { division: 4, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    facilityTracks: [{ track: "training", tier: 3 }],
    activeStaffSalaries: [{ salary: 15_000 }],
    facilitiesEnabled: false,
  });
  assert.equal(result.projected_facility_upkeep, 0, "gated bag facilitiesEnabled=false");
  assert.equal(result.projected_staff_salary, 0, "gated bag facilitiesEnabled=false");
});

test("computeFinanceForecast (#3236): akademi-drift = antal pladser × DRIFT_PER_SEASON", () => {
  const withAcademy = computeFinanceForecast({
    team: { division: 4, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    academyRiderCount: 4,
  });
  // ACADEMY.DRIFT_PER_SEASON = 5_000 (academyFlag.js).
  assert.equal(withAcademy.projected_academy_drift, -20_000);
  assert.equal(withAcademy.inputs.academy_rider_count, 4);

  const noAcademy = computeFinanceForecast({
    team: { division: 4, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    academyRiderCount: 0,
  });
  assert.equal(noAcademy.projected_academy_drift, 0);
});

test("computeFinanceForecast (#3236): D2-hold med facilitets-/akademi-investering — afvigelsen falder markant", () => {
  // Mirrors audit #3198 §3: et D2-hold der investerer i faciliteter+akademi+staff
  // fik tidligere et forecast der var >50% for optimistisk, fordi disse 4
  // udgiftsstrømme slet ikke indgik.
  const noInvestment = computeFinanceForecast({
    team: { division: 2, sponsor_income: 400_000 },
    riders: Array.from({ length: 18 }, () => ({ salary: 8_000, prize_earnings_bonus: 6_000 })),
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  });
  const withInvestment = computeFinanceForecast({
    team: { division: 2, sponsor_income: 400_000 },
    riders: Array.from({ length: 18 }, () => ({ salary: 8_000, prize_earnings_bonus: 6_000 })),
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    facilityTracks: [{ track: "training", tier: 3 }, { track: "medical", tier: 2 }],
    activeStaffSalaries: [{ salary: 18_000 }],
    academyRiderCount: 4,
    facilitiesEnabled: true,
  });
  // Investeringen trækker ekstra facility_upkeep+staff_salary+academy_drift
  // fra nettoet — begge hold har samme upkeep (samme division), så forskellen
  // isolerer PRÆCIS de 3 nye udgiftsstrømme facility/staff/academy leverer.
  const extraCost = noInvestment.projected_net - withInvestment.projected_net;
  assert.ok(extraCost > 0, "investerende hold skal have lavere net end ikke-investerende");
  assert.equal(
    extraCost,
    -withInvestment.projected_facility_upkeep
      - withInvestment.projected_staff_salary
      - withInvestment.projected_academy_drift
  );
});

// ─── #981 · Realiseret sæson-præmie som gulv for prize-estimatet ──────────────

test("computeFinanceForecast (#981): prize-prognosen kan ikke være lavere end realiseret sæson-præmie", () => {
  const base = {
    team: { sponsor_income: 240_000, balance: 500_000 },
    riders: [{ salary: 10_000, prize_earnings_bonus: 833_197 }],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  };

  // Issue-casen: rolling avg 833.197, men holdet har allerede tjent 1.347.000.
  const floored = computeFinanceForecast({ ...base, realizedSeasonPrize: 1_347_000 });
  assert.equal(floored.projected_prize, 1_347_000);
  assert.equal(floored.inputs.prize_basis, "realized_season_floor");
  assert.equal(floored.inputs.prize_rolling_avg, 833_197);
  assert.equal(floored.inputs.realized_season_prize, 1_347_000);

  // Realiseret < rolling → rolling avg er stadig estimatet.
  const rolling = computeFinanceForecast({ ...base, realizedSeasonPrize: 100_000 });
  assert.equal(rolling.projected_prize, 833_197);
  assert.equal(rolling.inputs.prize_basis, "rolling_avg");

  // Param udeladt = uændret legacy-adfærd.
  const defaulted = computeFinanceForecast(base);
  assert.equal(defaulted.projected_prize, 833_197);
  assert.equal(defaulted.inputs.realized_season_prize, 0);
});

test("computeFinanceForecast (#981): negativ/ugyldig realizedSeasonPrize ignoreres", () => {
  const base = {
    team: { sponsor_income: 240_000 },
    riders: [{ salary: 10_000, prize_earnings_bonus: 50_000 }],
    debtCeiling: 900_000,
  };
  assert.equal(
    computeFinanceForecast({ ...base, realizedSeasonPrize: -25_000 }).projected_prize,
    50_000
  );
  assert.equal(
    computeFinanceForecast({ ...base, realizedSeasonPrize: Number.NaN }).projected_prize,
    50_000
  );
});

// ─── #982 · Risk-tier skal respektere realiseret balance ──────────────────────

test("computeFinanceForecast (#982): absorberbart underskud med stor kassebeholdning → gul, ikke rød", () => {
  // Issue-arketypen: solvent hold med stor indtægt/kassebeholdning og dyr
  // roster. Net er under -50K, men holdet er på ingen måde konkurs-truet.
  const result = computeFinanceForecast({
    team: { sponsor_income: 240_000, balance: 2_500_000 },
    riders: Array.from({ length: 20 }, () => ({
      salary: 25_000,
      prize_earnings_bonus: 8_000,
    })),
    totalDebt: 0,
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  });
  // net = 240K + 160K - 500K = -100K → < -50K, men slutbalance 2,4M > 0 → gul.
  assert.equal(result.projected_net, -100_000);
  assert.equal(result.risk_tier, "yellow");
  // Underskuddet er reelt — negative_net-warningen består.
  assert.ok(result.warnings.find((w) => w.code === "negative_net"));
});

test("computeFinanceForecast (#982): samme underskud uden balance-buffer → stadig rød", () => {
  const result = computeFinanceForecast({
    team: { sponsor_income: 240_000, balance: 20_000 },
    riders: Array.from({ length: 20 }, () => ({
      salary: 25_000,
      prize_earnings_bonus: 8_000,
    })),
    totalDebt: 0,
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
  });
  // Slutbalance 20K - 100K = -80K < 0 → projiceret insolvens → rød.
  assert.equal(result.risk_tier, "red");
});

test("computeFinanceForecast (#982): debt > 80% af loftet er stadig rød uanset kassebeholdning", () => {
  const result = computeFinanceForecast({
    team: { sponsor_income: 240_000, balance: 3_000_000 },
    riders: [],
    totalDebt: 800_000,
    debtCeiling: 900_000,
  });
  assert.equal(result.risk_tier, "red");
});

test("computeFinanceForecast (#982): debt-trend lader underskud æde balance før ny gæld", () => {
  const base = {
    team: { sponsor_income: 240_000 },
    riders: Array.from({ length: 10 }, () => ({
      salary: 40_000,
      prize_earnings_bonus: 0,
    })),
    totalDebt: 400_000,
    debtCeiling: 600_000,
    currentSeasonNumber: 1,
  };

  // net = 240K - 400K = -160K. Uden buffer: 400K + 320K = 720K > 600K → trend rød.
  const noBuffer = computeFinanceForecast({
    ...base,
    team: { ...base.team, balance: 0 },
  });
  assert.equal(noBuffer.risk_tier, "red");
  assert.ok(noBuffer.warnings.find((w) => w.code === "debt_trend"));

  // 1M i kassen: 2 sæsoners underskud (320K) dækkes af balancen → ingen ny gæld,
  // ingen trend-warning, gul (underskud + debt-ratio 67%).
  const buffered = computeFinanceForecast({
    ...base,
    team: { ...base.team, balance: 1_000_000 },
  });
  assert.equal(buffered.risk_tier, "yellow");
  assert.equal(buffered.warnings.find((w) => w.code === "debt_trend"), undefined);
});

// ─── Multi-sæson forecast (2026-05-21) ────────────────────────────────────────

test("computeMultiSeasonForecast — seasonsAhead=1 returnerer ét forecast", () => {
  const result = computeMultiSeasonForecast({ ...ARCHETYPES.healthy, seasonsAhead: 1 });
  assert.equal(result.forecasts.length, 1);
  assert.equal(result.forecasts[0].is_estimate, false);
  assert.equal(result.forecasts[0].estimate_basis, "actual_state");
  assert.equal(result.summary.seasons_ahead, 1);
  assert.equal(result.summary.from_season, 2);
  assert.equal(result.summary.to_season, 2);
});

test("computeMultiSeasonForecast — seasonsAhead=3 returnerer 3 forecasts, sæson 2-3 er estimater", () => {
  const result = computeMultiSeasonForecast({ ...ARCHETYPES.healthy, seasonsAhead: 3 });
  assert.equal(result.forecasts.length, 3);
  assert.equal(result.forecasts[0].is_estimate, false);
  assert.equal(result.forecasts[1].is_estimate, true);
  assert.equal(result.forecasts[2].is_estimate, true);
  assert.equal(result.forecasts[0].season_number, 2);
  assert.equal(result.forecasts[1].season_number, 3);
  assert.equal(result.forecasts[2].season_number, 4);
});

test("computeMultiSeasonForecast — seasonsAhead clampes til 1-5", () => {
  const tooLow = computeMultiSeasonForecast({ ...ARCHETYPES.healthy, seasonsAhead: 0 });
  assert.equal(tooLow.forecasts.length, 1);
  const tooHigh = computeMultiSeasonForecast({ ...ARCHETYPES.healthy, seasonsAhead: 10 });
  assert.equal(tooHigh.forecasts.length, 5);
  const negative = computeMultiSeasonForecast({ ...ARCHETYPES.healthy, seasonsAhead: -5 });
  assert.equal(negative.forecasts.length, 1);
});

test("computeMultiSeasonForecast — rolling balance ruller fra én sæson til næste", () => {
  const result = computeMultiSeasonForecast({ ...ARCHETYPES.healthy, seasonsAhead: 3 });
  const [s1, s2, s3] = result.forecasts;
  assert.equal(s1.starting_balance, 850_000);
  assert.equal(s1.ending_balance, 850_000 + s1.projected_net);
  assert.equal(s2.starting_balance, s1.ending_balance, "sæson 2 starter hvor sæson 1 endte");
  assert.equal(s3.starting_balance, s2.ending_balance, "sæson 3 starter hvor sæson 2 endte");
  assert.equal(result.summary.starting_balance, 850_000);
  assert.equal(result.summary.ending_balance, s3.ending_balance);
});

test("computeMultiSeasonForecast — gæld-tung manager: lån decay'er over sæsoner", () => {
  const result = computeMultiSeasonForecast({ ...ARCHETYPES.debtHeavy, seasonsAhead: 3 });
  const [s1, s2, s3] = result.forecasts;
  // Loan-interest = amount × interest_rate; med 25% decay per sæson:
  //   s1: 1.000.000 × 0.10 = -100.000
  //   s2: ~750.000 × 0.10 = ~-75.000
  //   s3: ~562.500 × 0.10 = ~-56.250
  assert.ok(s1.projected_loan_interest <= -99_000);
  assert.ok(s2.projected_loan_interest > s1.projected_loan_interest, "rente falder med decay");
  assert.ok(s3.projected_loan_interest > s2.projected_loan_interest);
});

test("computeMultiSeasonForecast (#3236): facilitets-/staff-/akademi-udgifter er status-quo over hele horisonten", () => {
  const result = computeMultiSeasonForecast({
    ...ARCHETYPES.healthy,
    seasonsAhead: 3,
    facilityTracks: [{ track: "training", tier: 2 }],
    activeStaffSalaries: [{ salary: 10_000 }],
    academyRiderCount: 3,
    facilitiesEnabled: true,
  });
  const [s1, s2, s3] = result.forecasts;
  // "Intet ændrer sig"-antagelsen gælder facilities/staff/akademi ligesom
  // roster/salary — samme beløb i alle 3 sæsoner.
  for (const s of [s1, s2, s3]) {
    assert.equal(s.projected_facility_upkeep, -3_500, "tier 2 training-upkeep");
    assert.equal(s.projected_staff_salary, -10_000);
    assert.equal(s.projected_academy_drift, -15_000, "3 pladser × 5_000");
  }
});

test("computeMultiSeasonForecast — sæson 2+ bruger variabel sponsor (intro kun sæson 1)", () => {
  const result = computeMultiSeasonForecast({
    ...ARCHETYPES.healthy,
    currentSeasonNumber: 0, // target = sæson 1, 2, 3
    seasonsAhead: 3,
  });
  // Sæson 1 = intro (fast 240K), sæson 2-3 = variabel (200K base + 0-150K)
  assert.equal(result.forecasts[0].inputs.sponsor_mode, "intro");
  assert.equal(result.forecasts[1].inputs.sponsor_mode, "fallback");
  assert.equal(result.forecasts[2].inputs.sponsor_mode, "fallback");
});

test("computeMultiSeasonForecast — worst_risk_tier = max over alle sæsoner", () => {
  // Healthy starter grøn, men bliver mere usikker hvis gæld dukker op.
  // Vi bruger marginal som har gul-zone net.
  const result = computeMultiSeasonForecast({ ...ARCHETYPES.marginal, seasonsAhead: 3 });
  const tiers = result.forecasts.map((f) => f.risk_tier);
  const tierOrder = { green: 0, yellow: 1, red: 2 };
  const expectedWorst = tiers.reduce(
    (worst, t) => (tierOrder[t] > tierOrder[worst] ? t : worst),
    "green"
  );
  assert.equal(result.summary.worst_risk_tier, expectedWorst);
});

test("computeMultiSeasonForecast (#981): realizedSeasonPrize-gulvet gælder alle sæsoner", () => {
  const result = computeMultiSeasonForecast({
    ...ARCHETYPES.healthy,
    realizedSeasonPrize: 500_000, // > rolling 18×6K = 108K
    seasonsAhead: 3,
  });
  for (const f of result.forecasts) {
    assert.equal(f.projected_prize, 500_000);
    assert.equal(f.inputs.prize_basis, "realized_season_floor");
  }
});

test("computeMultiSeasonForecast — alle warnings aggregeres med sæson-stempel", () => {
  const result = computeMultiSeasonForecast({ ...ARCHETYPES.nearBankrupt, seasonsAhead: 2 });
  assert.ok(result.warnings_all.length > 0);
  for (const w of result.warnings_all) {
    assert.ok(Number.isInteger(w.season_number));
    assert.ok(typeof w.is_estimate === "boolean");
  }
});

test("FORECAST_THRESHOLDS er frosset og matcher 07g-spec", () => {
  assert.equal(FORECAST_THRESHOLDS.RISK_NET_GREEN_THRESHOLD, 50_000);
  assert.equal(FORECAST_THRESHOLDS.RISK_NET_RED_THRESHOLD, -50_000);
  assert.equal(FORECAST_THRESHOLDS.RISK_DEBT_GREEN_RATIO, 0.5);
  assert.equal(FORECAST_THRESHOLDS.RISK_DEBT_YELLOW_RATIO, 0.8);
  assert.equal(FORECAST_THRESHOLDS.CONFIDENCE_BAND_PCT, 0.2);
  assert.throws(() => {
    FORECAST_THRESHOLDS.RISK_NET_GREEN_THRESHOLD = 999;
  });
});

// ─── #3899 · Regnskabsopstilling: sponsor-opsplitning ─────────────────────────

test("computeFinanceForecast (#3899): sponsor base + variabel summerer PRÆCIST til projected_sponsor (variable mode)", () => {
  const result = computeFinanceForecast({
    team: { id: "team-2", division: 3, sponsor_income: 240_000 },
    boardModifier: 0.93, // ikke-runde modifier for at eksponere afrundingsdrift
    pulloutFactor: 0.97,
    currentSeasonNumber: 1,
    lastSeasonStandings: [
      { team_id: "team-1", division: 3, total_points: 180, rank_in_division: 1 },
      { team_id: "team-2", division: 3, total_points: 120, rank_in_division: 2 },
      { team_id: "team-3", division: 3, total_points: 60, rank_in_division: 3 },
    ],
    riders: [],
    debtCeiling: 900_000,
  });
  assert.equal(result.inputs.sponsor_mode, "variable");
  assert.equal(
    result.projected_sponsor_base + result.projected_sponsor_variable,
    result.projected_sponsor,
    "base + variabel skal summere præcist (residual-metode, ingen selvstændig afrundingsdrift)"
  );
  assert.ok(result.projected_sponsor_variable > 0, "variabel skal være > 0 for et hold med points/rank");
});

test("computeFinanceForecast (#3899): kontrakt-mode har variabel = 0, base = hele beløbet", () => {
  const result = computeFinanceForecast({
    team: { id: "team-1", division: 2, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    activeContract: { guaranteed_base: 500_000, expires_after_season: 5, sponsor_name: "Acme" },
  });
  assert.equal(result.inputs.sponsor_mode, "contract");
  assert.equal(result.projected_sponsor_variable, 0);
  assert.equal(result.projected_sponsor_base, result.projected_sponsor);
  assert.equal(result.projected_sponsor_base, 500_000);
});

// ─── #3899 · Løn: sæson 3-markedsformlen ──────────────────────────────────────

test("computeFinanceForecast (#3899): sæson < 3 bruger status quo (sum af riders.salary)", () => {
  const result = computeFinanceForecast({
    team: { division: 2, sponsor_income: 240_000 },
    riders: [
      { salary: 12_000, prize_earnings_bonus: 0, market_value: 999_999 }, // market_value ignoreres < S3
      { salary: 8_000, prize_earnings_bonus: 0, market_value: 999_999 },
    ],
    debtCeiling: 900_000,
    targetSeasonNumber: 2,
  });
  assert.equal(result.projected_salary, -20_000);
  assert.equal(result.inputs.salary_basis, "status_quo");
});

test("computeFinanceForecast (#7196): sæson >= 3 viser kontraktens løn, og udløbende kontrakter vises med forlængelsens løn", () => {
  const cpv = 200_000;
  const extension = computeFrozenSalary({ current_production_value: cpv });
  const result = computeFinanceForecast({
    team: { division: 2, sponsor_income: 240_000 },
    riders: [
      // Kontrakten løber ind i target-sæsonen: kontraktens løn, ikke en genberegning.
      { salary: 55_000, prize_earnings_bonus: 0, current_production_value: cpv, contract_end_season: 5 },
      // Kontrakten udløber før target-sæsonen: lønnen ved en forlængelse.
      { salary: 999_999, prize_earnings_bonus: 0, current_production_value: cpv, contract_end_season: 4 },
    ],
    debtCeiling: 900_000,
    targetSeasonNumber: 5,
  });
  assert.equal(result.inputs.salary_basis, "contracts");
  assert.equal(result.projected_salary, -(55_000 + extension));
});

test("computeFinanceForecast (#3989): markedsværdi påvirker IKKE lønprognosen", () => {
  // Rod-årsagen bag #3986: prognosen prissatte efter market_value, så et ungt
  // talent med enorm karriere-NPV men lav nuværende leverance så ud til at koste
  // en formue. To ryttere med SAMME leverance skal koste det samme, uanset hvad
  // markedet vil give for dem.
  const talent = { current_production_value: 50_000, market_value: 8_000_000, base_value: 8_000_000 };
  const veteran = { current_production_value: 50_000, market_value: 20_000, base_value: 20_000 };
  const args = { team: { division: 2 }, debtCeiling: 900_000, targetSeasonNumber: 3 };

  const a = computeFinanceForecast({ ...args, riders: [talent] });
  const b = computeFinanceForecast({ ...args, riders: [veteran] });
  assert.equal(a.projected_salary, b.projected_salary, "løn må ALDRIG afhænge af markedsværdi");
  assert.equal(a.projected_salary, -computeFrozenSalary({ current_production_value: 50_000 }));
});

test("computeFinanceForecast (#3989): manglende current_production_value falder tilbage på kontrakt-fallbacken", () => {
  const withNeither = computeFinanceForecast({
    team: { division: 2 },
    riders: [{}],
    debtCeiling: 900_000,
    targetSeasonNumber: 3,
  });
  assert.equal(withNeither.projected_salary, -computeFrozenSalary({}));
});

test("computeFinanceForecast (#3989): lønnen er monotont voksende i leverance og division-blind", () => {
  const at = (cpv) => computeFrozenSalary({ current_production_value: cpv });
  assert.ok(at(200_000) > at(100_000) && at(100_000) > at(10_000), "bedre rytter skal ALTID koste mere");
  // Ankeret: en rytter der leverer præcis 100.000 koster 100.000 × satsen.
  assert.equal(at(100_000), Math.round(100_000 * SALARY_RATE_PRODUCTION));

  // Samme trup, fire divisioner → præcis samme lønlinje.
  const riders = [{ current_production_value: 120_000 }, { current_production_value: 40_000 }];
  const salaries = [1, 2, 3, 4].map((division) => computeFinanceForecast({
    team: { division }, riders, debtCeiling: 900_000, targetSeasonNumber: 3,
  }).projected_salary);
  assert.equal(new Set(salaries).size, 1, `løn må ikke skalere med division, fik ${JSON.stringify(salaries)}`);
});

// ─── #3899 · Præmie-interval (kvartilbånd af divisionens målte per-hold-præmie) ─

test("#5940: own estimate determines both bounds for low/high values and every division", () => {
  for (const estimate of [200, 200000]) {
    for (const division of [1, 4]) {
      const result = computeFinanceForecast({ team: { division }, targetSeasonNumber: 5,
        riders: [{ prize_earnings_bonus: estimate }], divisionPrizeSamples: [100, 200, 300, 400] });
      assert.equal(result.projected_prize, estimate);
      assert.equal(result.prize_low, estimate * 0.8);
      assert.equal(result.prize_high, estimate * 1.2);
      assert.ok(result.prize_high > estimate);
      assert.equal(result.projected_net - result.confidence_low, estimate - result.prize_low);
      assert.equal(result.confidence_high - result.projected_net, result.prize_high - estimate);
      assert.equal(result.inputs.prize_interval_method, undefined);
      assert.equal(result.inputs.prize_interval_sample_size, undefined);
    }
  }
});

test("#5940: zero prize estimate has a nonnegative zero interval", () => {
  const result = computeFinanceForecast({ team: { division: 4 }, riders: [], targetSeasonNumber: 5 });
  assert.equal(result.projected_prize, 0);
  assert.equal(result.prize_low, 0);
  assert.equal(result.prize_high, 0);
  assert.equal(result.confidence_low, result.confidence_high);
});
// ─── #3986 · Stab/faciliteter vs. divisions-upkeep ────────────────────────────

test("computeFinanceForecast (#3986): projected_staff_facilities = facility_upkeep + staff_salary — UDEN divisions-upkeep", () => {
  const result = computeFinanceForecast({
    team: { division: 2, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    facilityTracks: [{ track: "training", tier: 2 }],
    activeStaffSalaries: [{ salary: 10_000 }],
    facilitiesEnabled: true,
  });
  assert.equal(
    result.projected_staff_facilities,
    result.projected_facility_upkeep + result.projected_staff_salary,
  );
  // Divisions-upkeep er en SELVSTÆNDIG linje og må ikke tælle med to gange.
  assert.equal(result.projected_upkeep, -70_000);
  assert.notEqual(result.projected_staff_facilities, 0, "forudsætning: der ER en facilitets-/stabsudgift");
  assert.ok(
    Math.abs(result.projected_staff_facilities) < Math.abs(result.projected_upkeep),
    "aggregatet må ikke længere domineres af upkeep",
  );
  // Akademi-drift er heller ikke en del af aggregatet (separat linje).
  assert.equal(result.inputs.academy_rider_count, 0);
});

test("computeFinanceForecast (#3986): nettoen er uændret — upkeep flyttes, det forsvinder ikke", () => {
  const args = {
    team: { division: 2, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    facilityTracks: [{ track: "training", tier: 2 }],
    activeStaffSalaries: [{ salary: 10_000 }],
    facilitiesEnabled: true,
  };
  const r = computeFinanceForecast(args);
  // Rapporterings-invariant: summen af de VISTE linjer = projected_net.
  const visteLinjer =
    r.projected_sponsor + r.projected_prize + r.projected_salary + r.projected_loan_interest
    + r.projected_upkeep + r.projected_staff_facilities + r.projected_academy_drift;
  assert.equal(visteLinjer, r.projected_net, "de viste linjer skal summe til nettoen");
});

test("computeFinanceForecast (#3986): den rapporterede D2-sag — 164.910 var 140.000 upkeep + 24.910 stab/faciliteter", () => {
  // @arongreve 19/8: prognosen viste 164.910 mens hans egen hovedregning på tre
  // stab/faciliteter gav ca. 24.600. Differencen var UPKEEP_BY_DIVISION[2].
  const r = computeFinanceForecast({
    team: { division: 2, sponsor_income: 240_000 },
    riders: [],
    debtCeiling: 900_000,
    currentSeasonNumber: 1,
    activeStaffSalaries: [{ salary: 24_910 }],
    facilitiesEnabled: true,
  });
  assert.equal(r.projected_staff_facilities, -24_910, "linjen viser nu kun det manageren selv har ansat/bygget");
  // Historisk var tallet 140.000 (dengang sagen blev rapporteret); satsen er halveret 23/8 (S3).
  assert.equal(r.projected_upkeep, -70_000, "upkeep står for sig selv");
  assert.equal(r.projected_staff_facilities + r.projected_upkeep, -94_910, "sammenlagt (post-halvering)");
});

// ─── #3899 · Multi-sæson: division-stikprøve threades gennem hele horisonten ──

test("#5940: own-estimate interval stays coherent throughout the forecast horizon", () => {
  const result = computeMultiSeasonForecast({ ...ARCHETYPES.healthy, seasonsAhead: 3 });
  for (const f of result.forecasts) {
    const spread = Math.round(f.projected_prize * 0.2);
    assert.equal(f.prize_low, Math.max(0, f.projected_prize - spread));
    assert.equal(f.prize_high, f.projected_prize + spread);
  }
});
test("computeMultiSeasonForecast (#3899): lønsystemet skifter til markedsformlen fra sæson 3, ikke før", () => {
  const result = computeMultiSeasonForecast({
    team: { id: "t-wage", division: 2, balance: 500_000 },
    riders: [{ salary: 10_000, prize_earnings_bonus: 0, current_production_value: 100_000 }],
    currentSeasonNumber: 1, // target sæsoner: 2, 3, 4
    seasonsAhead: 3,
    debtCeiling: 900_000,
  });
  const [s2, s3, s4] = result.forecasts;
  assert.equal(s2.season_number, 2);
  assert.equal(s2.inputs.salary_basis, "status_quo");
  assert.equal(s3.season_number, 3);
  assert.equal(s3.inputs.salary_basis, "contracts");
  assert.equal(s4.season_number, 4);
  assert.equal(s4.inputs.salary_basis, "contracts");
  // #7196: uden kendt udløbssæson er kontraktens løn den, der trækkes.
  assert.equal(s3.projected_salary, -10_000);
});

test("#5940: a strong club keeps upside over its own estimate", () => {
  const result = computeFinanceForecast({ team: { division: 3 }, targetSeasonNumber: 5,
    riders: [{ prize_earnings_bonus: 200000 }], divisionPrizeSamples: [0, 100, 200, 300, 90000, 120000, 180000] });
  assert.equal(result.prize_high, 240000);
  assert.ok(result.prize_low >= 0);
  assert.equal(result.projected_prize, 200000);
});
test("#5940: a low-division club uses its own estimate", () => {
  const result = computeFinanceForecast({ team: { division: 3 }, targetSeasonNumber: 5,
    riders: [{ prize_earnings_bonus: 200 }], divisionPrizeSamples: [100, 200, 300, 400] });
  assert.equal(result.prize_low, 160);
  assert.equal(result.prize_high, 240);
});

// #7928 (ejer 4/12, W1): uden valgt sponsor regner prognosen med den sikre
// aftale (samme tilbud som Sponsorer -> Naeste saeson), ikke den gamle
// base+variabel-model. Bestyrelsens modifier ganges paa garantien.
test("#7928: default-aftalen bruges naar intet valg daekker naeste saeson", () => {
  const forecast = computeFinanceForecast({
    team: { id: "t1", division: 2, balance: 500_000 },
    boardModifier: 1.2,
    currentSeasonNumber: 6,
    activeContract: { start_season: 6, expires_after_season: 6, guaranteed_base: 571_125, sponsor_name: "Old" },
    pendingContract: null,
    defaultContract: {
      start_season: 7, expires_after_season: 7, guaranteed_base: 515_200,
      per_race_day_rate: 415, sponsor_name: "Safe Sponsor",
    },
  });
  assert.equal(forecast.inputs.sponsor_source, "default");
  assert.equal(forecast.inputs.sponsor_mode, "contract");
  assert.equal(forecast.inputs.sponsor_base, 515_200);
  assert.equal(forecast.projected_sponsor_base, Math.round(515_200 * 1.2));
  assert.equal(forecast.projected_sponsor_variable, 0);
  assert.equal(forecast.inputs.sponsor_breakdown.sponsor_name, "Safe Sponsor");
});

test("#7928: et pending valg vinder over default-aftalen", () => {
  const forecast = computeFinanceForecast({
    team: { id: "t1", division: 2, balance: 500_000 },
    currentSeasonNumber: 6,
    pendingContract: { start_season: 7, expires_after_season: 8, guaranteed_base: 400_000 },
    defaultContract: { start_season: 7, expires_after_season: 7, guaranteed_base: 515_200 },
  });
  assert.equal(forecast.inputs.sponsor_source, "pending");
  assert.equal(forecast.inputs.sponsor_base, 400_000);
});

test("#8966: den sikre aftale gaelder i alle saesoner, hvor intet andet er valgt", () => {
  const multi = computeMultiSeasonForecast({
    team: { id: "t1", division: 2, balance: 500_000 },
    currentSeasonNumber: 6,
    seasonsAhead: 5,
    activeContract: { start_season: 5, expires_after_season: 7, guaranteed_base: 400_000 },
    defaultContract: { start_season: 7, expires_after_season: 7, guaranteed_base: 515_200 },
  });
  assert.deepEqual(
    multi.forecasts.map((f) => [f.inputs.sponsor_source, f.projected_sponsor]),
    [["active", 400_000], ...Array(4).fill(["default", 515_200])],
  );
});

test("#8966: fejler opslaget, kan saesonen ikke beregnes, og det gamle tal staar ingen steder", () => {
  const multi = computeMultiSeasonForecast({
    team: { id: "t1", division: 2, balance: 500_000 },
    currentSeasonNumber: 6,
    seasonsAhead: 3,
    activeContract: { start_season: 5, expires_after_season: 7, guaranteed_base: 400_000 },
    defaultContractUnavailable: true,
  });
  const [covered, ...unknown] = multi.forecasts;
  assert.equal(covered.inputs.sponsor_unavailable, false);
  assert.equal(covered.projected_sponsor, 400_000);
  for (const season of unknown) {
    assert.equal(season.inputs.sponsor_unavailable, true);
    for (const key of ["projected_sponsor", "projected_sponsor_base", "projected_sponsor_variable",
      "projected_division_adjustment", "projected_net", "confidence_low", "confidence_high", "risk_tier", "ending_balance"]) {
      assert.equal(season[key], null, key);
    }
    for (const key of ["sponsor_base", "sponsor_variable", "sponsor_mode", "sponsor_gross", "sponsor_breakdown"]) {
      assert.equal(season.inputs[key], null, key);
    }
    assert.deepEqual(season.warnings, []);
  }
  assert.deepEqual(
    [multi.summary.total_net, multi.summary.ending_balance, multi.summary.worst_risk_tier], [null, null, null]);
});

// #7928 Q13 (ejer 4/12): etapepuljen ved alle etaper vises som informativ linje.
// Default-aftalen (ikke valgt) giver null, og netto aendres ikke.
test("#7928 Q13: sponsor_stage_pool = kontraktens etapepulje, null for default-aftalen", () => {
  const base = {
    team: { id: "t1", division: 2, balance: 500_000 },
    currentSeasonNumber: 6,
  };
  const pending = computeFinanceForecast({
    ...base,
    pendingContract: {
      start_season: 7, expires_after_season: 8, guaranteed_base: 238_000,
      guaranteed_fraction: 0.5, race_day_share: 0.58,
    },
  });
  assert.equal(pending.inputs.sponsor_source, "pending");
  assert.equal(pending.inputs.sponsor_stage_pool, Math.round(476_000 * 0.58));

  const withoutPool = computeFinanceForecast({
    ...base,
    pendingContract: { start_season: 7, expires_after_season: 8, guaranteed_base: 238_000 },
  });
  assert.equal(pending.projected_net, withoutPool.projected_net);

  const unchosen = computeFinanceForecast({
    ...base,
    defaultContract: { start_season: 7, expires_after_season: 7, guaranteed_base: 515_200 },
  });
  assert.equal(unchosen.inputs.sponsor_source, "default");
  assert.equal(unchosen.inputs.sponsor_stage_pool, null);

  // Codex P2 (#9146): en kontrakt der fortsaetter ind i target-saesonen har en
  // laast per_race_day_rate og et ukendt etapetal dér, saa puljen udelades.
  const continuing = computeFinanceForecast({
    ...base,
    activeContract: {
      start_season: 6, expires_after_season: 8, guaranteed_base: 238_000,
      guaranteed_fraction: 0.5, race_day_share: 0.58, per_race_day_rate: 4_000,
    },
  });
  assert.equal(continuing.inputs.sponsor_source, "active");
  assert.equal(continuing.inputs.sponsor_stage_pool, null);
});

// ─── #4025 · ryttere der går på pension ved skiftet ───────────────────────────
// Lønkørslen trækker ikke løn for dem (#4153), så prognosen må heller ikke.

test("computeFinanceForecast (#4025): en rytter der går på pension ved skiftet tæller ikke i lønnen", () => {
  const base = {
    team: { division: 2, sponsor_income: 240_000 },
    riders: [
      { id: "stays", salary: 55_000, prize_earnings_bonus: 0, current_production_value: 200_000, contract_end_season: 6 },
      { id: "retires", salary: 30_000, prize_earnings_bonus: 0, current_production_value: 100_000, contract_end_season: 6 },
      { id: "retires-expired", salary: 10_000, prize_earnings_bonus: 0, current_production_value: 50_000, contract_end_season: 4 },
    ],
    debtCeiling: 900_000,
    targetSeasonNumber: 5,
  };
  const result = computeFinanceForecast({ ...base, retiringRiderIds: new Set(["retires", "retires-expired"]) });
  assert.equal(result.projected_salary, -55_000);
  assert.equal(result.inputs.retiring_rider_count, 2);
  const without = computeFinanceForecast(base);
  assert.equal(without.inputs.retiring_rider_count, 0);
  assert.equal(result.projected_net - without.projected_net, without.projected_salary * -1 - 55_000);
});

test("computeMultiSeasonForecast (#4025): den pensionerede er ude i alle sæsoner, ikke kun den første", () => {
  const result = computeMultiSeasonForecast({
    team: { id: "t", division: 2, balance: 0, sponsor_income: 240_000 },
    riders: [
      { id: "stays", salary: 55_000, current_production_value: 200_000, contract_end_season: 99 },
      { id: "retires", salary: 30_000, current_production_value: 100_000, contract_end_season: 99 },
    ],
    currentSeasonNumber: 4,
    seasonsAhead: 3,
    retiringRiderIds: new Set(["retires"]),
  });
  assert.deepEqual(result.forecasts.map((f) => f.projected_salary), [-55_000, -55_000, -55_000]);
});

test("computeFinanceForecast (#8966): en rytter på vej på pension tæller ikke i præmieestimatet", () => {
  const riders = [
    { id: "stays", salary: 1_000, prize_earnings_bonus: 40_000, contract_end_season: 6 },
    { id: "retires", salary: 1_000, prize_earnings_bonus: 15_000, contract_end_season: 6 },
  ];
  const base = { team: { division: 2, sponsor_income: 240_000 }, riders, targetSeasonNumber: 5 };
  const all = computeFinanceForecast(base);
  const result = computeFinanceForecast({ ...base, retiringRiderIds: new Set(["retires"]) });
  assert.equal(all.inputs.prize_rolling_avg, 55_000);
  assert.equal(result.inputs.prize_rolling_avg, 40_000);
  assert.equal(result.projected_prize, 40_000);
});

test("forecastRoster (#8966): kun ryttere med allerede udløbet kontrakt er ude", () => {
  const riders = [
    { id: "expired", contract_end_season: 3 },
    { id: "expires-now", contract_end_season: 4 },
    { id: "later", contract_end_season: 6 },
    { id: "none", contract_end_season: null },
  ];
  assert.deepEqual(forecastRoster(riders, 4).map((r) => r.id), ["expires-now", "later", "none"]);
  assert.equal(forecastRoster(riders, null).length, 4);
});

test("#8966: en valgt flerårig aftale gælder alle sine år, også efter det første", () => {
  const multi = computeMultiSeasonForecast({
    team: { id: "t1", division: 2, balance: 500_000 },
    currentSeasonNumber: 6,
    seasonsAhead: 4,
    activeContract: { start_season: 5, expires_after_season: 6, guaranteed_base: 400_000 },
    pendingContract: { start_season: 7, expires_after_season: 9, guaranteed_base: 600_000 },
    defaultContract: { start_season: 7, expires_after_season: 7, guaranteed_base: 515_200 },
  });
  assert.deepEqual(
    multi.forecasts.map((f) => [f.inputs.sponsor_source, f.projected_sponsor]),
    [["pending", 600_000], ["pending", 600_000], ["pending", 600_000], ["default", 515_200]],
  );
});

test("#8966: et parkeret hold får ingen sponsor i prognosen, som ved skiftet", () => {
  const multi = computeMultiSeasonForecast({
    team: { id: "t1", division: 2, balance: 500_000, parked_at: "2026-12-01T00:00:00Z" },
    currentSeasonNumber: 6,
    seasonsAhead: 2,
    defaultContract: { start_season: 7, expires_after_season: 7, guaranteed_base: 515_200 },
    riders: [{ id: "r1", salary: 40_000, contract_end_season: 9 }],
    noUpkeep: true,
  });
  for (const season of multi.forecasts) {
    assert.equal(season.projected_sponsor, 0);
    assert.equal(season.projected_division_adjustment, 0);
    assert.equal(season.projected_net, -40_000);
    assert.equal(season.inputs.sponsor_parked, true);
  }
});

test("#8966: en ukendt startbalance giver ingen slutbalance og ingen risiko", () => {
  const multi = computeMultiSeasonForecast({
    team: { id: "t1", division: 2, balance: null },
    currentSeasonNumber: 6,
    seasonsAhead: 2,
    defaultContract: { start_season: 7, expires_after_season: 7, guaranteed_base: 515_200 },
  });
  assert.equal(multi.summary.starting_balance, null);
  assert.equal(multi.summary.ending_balance, null);
  for (const season of multi.forecasts) {
    assert.equal(season.starting_balance, null);
    assert.equal(season.risk_tier, null);
  }
});

test("forecastRoster (#8966): en solgt rytter, der venter på holdskiftet, lønnes stadig; en ventende frigivelse gør ikke", () => {
  const riders = [
    { id: "sold", contract_end_season: 3, pending_team_id: "buyer" },
    { id: "released", contract_end_season: 6 },
    { id: "stays", contract_end_season: 6 },
  ];
  assert.deepEqual(forecastRoster(riders, 4, new Set(["released"])).map((r) => r.id), ["sold", "stays"]);
});

test("#8966: en ukendt saldo giver intet gældsvarsel regnet ud fra en saldo på 0", () => {
  const input = {
    currentSeasonNumber: 6,
    defaultContract: { start_season: 7, expires_after_season: 7, guaranteed_base: 0 },
    riders: [{ id: "r1", salary: 400_000, contract_end_season: 9 }],
    totalDebt: 500_000,
    debtCeiling: 600_000,
    noUpkeep: true,
  };
  const known = computeFinanceForecast({ ...input, team: { id: "t1", division: 2, balance: 0 } });
  assert.ok(known.warnings.some((w) => w.code === "debt_trend"), "kendt saldo 0: varslet kommer");
  const unknown = computeFinanceForecast({ ...input, team: { id: "t1", division: 2, balance: null } });
  assert.equal(unknown.risk_tier, null);
  assert.ok(!unknown.warnings.some((w) => w.code === "debt_trend"), "ukendt saldo: intet varsel");
});
