// #9447 · Oekonomis nye Overblik (okon2): den rene regning. Reglen (A1): der
// gaettes aldrig et tal, og mangler et felt, staar linjen ikke.
import test from "node:test";
import assert from "node:assert/strict";
import {
  afterSwitch, balanceSeries, lastDayChange, nextSeasonLedger, prizeDetails, thisSeasonLedger,
  type FinanceTx,
} from "./financeOverviewModel.ts";

const NOW = Date.parse("2026-12-17T12:00:00Z");
const H = 60 * 60 * 1000;
const tx = (id: string, hoursAgo: number, amount: number, after: number | null): FinanceTx => ({
  id, amount, after_balance: after, created_at: new Date(NOW - hoursAgo * H).toISOString(),
});

test("kurven: et punkt pr. postering med saldo, dagens saldo til sidst, aeldste foerst", () => {
  const points = balanceSeries([tx("b", 10, 5, 450), tx("a", 50, 10, 400), tx("c", 5, 1, null)], 500, NOW);
  assert.deepEqual(points.map((p) => p.balance), [400, 450, 500]);
  assert.ok(points[0].at < points[1].at);
});

test("kurven: under to punkter tegnes ingen kurve, og intet uden saldo", () => {
  assert.deepEqual(balanceSeries([], 500, NOW), []);
  assert.deepEqual(balanceSeries([tx("a", 5, 1, null)], 500, NOW), []);
  assert.deepEqual(balanceSeries([tx("a", 5, 1, 500)], 500, NOW), [], "eet punkt, som allerede er dagens saldo");
});

test("seneste doegn: dagens saldo minus saldoen foer doegnet, med doegnets posteringer nyeste foerst", () => {
  const day = lastDayChange([tx("old", 30, 10, 416000), tx("p1", 20, 62000, 478000), tx("p2", 2, 22000, 500000)], 500000, NOW);
  assert.ok(day);
  assert.equal(day.delta, 84000);
  assert.deepEqual(day.postings.map((p) => p.id), ["p2", "p1"]);
});

test("seneste doegn: ingen linje uden postering aeldre end 24 timer, uden dens saldo eller uden nye posteringer", () => {
  assert.equal(lastDayChange([tx("p1", 2, 5, 500)], 500, NOW), null, "intet foer doegnet");
  assert.equal(lastDayChange([tx("old", 30, 5, null), tx("p1", 2, 5, 500)], 500, NOW), null, "saldoen mangler");
  assert.equal(lastDayChange([tx("old", 30, 5, 500)], 500, NOW), null, "intet sket i doegnet");
  assert.equal(lastDayChange([tx("old", 30, 5, 500), tx("p1", 2, 5, 505)], null, NOW), null, "ingen saldo i dag");
});

test("efter saesonskiftet: kun med gyldig dato, tal og complete === true", () => {
  const settlement = { transition_at: "2026-12-26T17:00:00Z", ending_balance: 515890, complete: true };
  assert.deepEqual(afterSwitch({ settlement }), { at: settlement.transition_at, balance: 515890 });
  assert.equal(afterSwitch({ settlement: { ...settlement, complete: undefined } }), null);
  assert.equal(afterSwitch({ settlement: { ...settlement, transition_at: null } }), null);
  assert.equal(afterSwitch({ settlement: { ...settlement, ending_balance: null } }), null);
  assert.equal(afterSwitch(null), null);
});

test("denne saeson: bogfoert loen, divisions-tillaeg og I alt kun fra feltet", () => {
  const s2 = {
    sponsor_season_start: 200000, sponsor_in_season_bonus: 20800, prize: 115000,
    // s2.salary er kontrakternes loen og maa aldrig bruges (#4025).
    salary: -999999, salary_booked: -180000, salary_is_booked: true,
    staff_salary: -24910, upkeep: 0, facility_upkeep: 0, academy_drift: 0, division_adjustment: 0,
  };
  const ledger = thisSeasonLedger({ s2, season: { next_number: 3 } }, []);
  assert.ok(ledger);
  assert.deepEqual(ledger.lines.map((l) => [l.id, l.amount]), [
    ["sponsor", 220800], ["prize", 115000], ["riderSalary", -180000], ["staffSalary", -24910],
  ]);
  assert.equal(ledger.lines.find((l) => l.id === "riderSalary")?.badge, undefined);
  assert.equal(ledger.total, null, "uden total_to_date eller net_to_date ingen I alt");
  assert.equal(thisSeasonLedger({ s2: { ...s2, total_to_date: 130890 } }, [])?.total, 130890);
  assert.equal(thisSeasonLedger({ s2: { ...s2, net_to_date: 130890 } }, [])?.total, 130890);

  const noWages = thisSeasonLedger({ s2: { ...s2, salary_booked: null, salary_is_booked: false } }, []);
  const salaryLine = noWages?.lines.find((l) => l.id === "riderSalary");
  assert.equal(salaryLine?.amount, null, "null = ingen loen, aldrig 0");
  assert.equal(salaryLine?.valueText, "dashboard:forecast.chip.noWagesBooked");

  const adjusted = thisSeasonLedger({ s2: { ...s2, division_adjustment: 15000, net_to_date: 145890 } }, []);
  assert.ok(adjusted);
  assert.equal(adjusted.lines.find((l) => l.id === "divisionAdjustment")?.amount, 15000);
  assert.equal(adjusted.lines.reduce((sum, l) => sum + (l.amount ?? 0), 0), adjusted.total, "linjerne gaar op i totalen");
});

test("drift: en linje kun, naar summen ikke er 0", () => {
  const s2 = { sponsor_season_start: 1, prize: 0, salary: 0, staff_salary: 0, upkeep: -140000, facility_upkeep: -9000, academy_drift: 0 };
  const running = thisSeasonLedger({ s2 }, [])?.lines.find((l) => l.id === "running");
  assert.equal(running?.amount, -149000);
  assert.equal(running?.details.length, 2);
  assert.equal(thisSeasonLedger({ s2: { ...s2, upkeep: 0, facility_upkeep: 0 } }, [])?.lines.some((l) => l.id === "running"), false);
});

test("praemier: pr. loeb (stoerst foerst) med rytterne under", () => {
  const rows = prizeDetails([
    { id: "1", race_id: "r2", race_name: "Demo Classic", amount: 33000 },
    {
      id: "2", race_id: "r1", race_name: "Giro Demo", amount: 62000,
      prize_breakdown: {
        stages: [{ stage_number: 4, amount: 38000, riders: [{ rider_id: "a", rider_name: "Jens", rank: 1, amount: 38000 }] }],
        classifications: [{ classification: "gc", amount: 24000, riders: [{ rider_id: "b", rider_name: "Bo", rank: 3, amount: 24000 }] }],
      },
    },
  ]);
  assert.deepEqual(rows.map((r) => [r.rawLabel ?? r.label, r.amount, r.level]), [
    ["Giro Demo", 62000, "race"],
    ["finance:ledger.prize.stageWin", 38000, "rider"],
    ["finance:ledger.prize.classificationPlace", 24000, "rider"],
    ["Demo Classic", 33000, "race"],
  ]);
});

test("praemier: kun loebspraemier i folden; bonussen faar sin egen raekke, saa folden giver linjen", () => {
  const rows = prizeDetails([
    { id: "1", race_id: "r1", race_name: "Giro Demo", amount: 62000 },
    { id: "2", race_id: null, description: "Bestyrelsesbonus", amount: 50000 },
  ], 92000);
  assert.deepEqual(rows.map((r) => [r.rawLabel ?? r.label, r.amount]), [
    ["Giro Demo", 62000],
    ["finance:report.reasonCode.season_end_division_bonus", 30000],
  ]);
  assert.equal(prizeDetails([{ id: "1", race_id: "r1", race_name: "Giro Demo", amount: 62000 }], 62000).length, 1);
});

test("naeste saeson: prognosens tal, spaend og vurdering; ingen aftale valgt staar ved sponsoren", () => {
  const forecast = {
    projected_sponsor: 220800, projected_sponsor_base: 220800, projected_prize: 210000, prize_low: 168000, prize_high: 252000,
    projected_salary: -180000, projected_staff_salary: -24910, projected_upkeep: 0, projected_facility_upkeep: 0,
    projected_academy_drift: 0, projected_net: 225890, confidence_low: 183890, confidence_high: 267890, risk_tier: "yellow",
    inputs: { sponsor_breakdown: { mode: "contract", base: 184000, sponsor_name: "Demo" }, sponsor_source: "default", board_modifier: 1.2 },
  };
  const ledger = nextSeasonLedger(forecast, 3);
  assert.ok(ledger);
  assert.deepEqual(ledger.lines.map((l) => l.amount), [220800, 210000, -180000, -24910]);
  assert.equal(ledger.total, 225890);
  assert.deepEqual(ledger.range, { low: 183890, high: 267890 });
  assert.equal(ledger.tier, "yellow");
  assert.equal(ledger.lines[0].badge, "dashboard:forecast.sponsorDetail.notChosen");
  const sponsor = ledger.lines[0].details;
  assert.deepEqual(sponsor.map((d) => [d.key, d.amount]), [["guarantee", 184000], ["board", 36800], ["stages", undefined], ["inSeason", undefined]]);
  assert.equal(sponsor[0].note?.key, "dashboard:forecast.sponsorDetail.defaultDeal", "uden valgt sponsor: Regnet med, ikke Kontraktens garanti");
  assert.equal(sponsor[2].note?.key, "dashboard:forecast.sponsorDetail.stagesChoose");
  assert.equal(sponsor[3].note?.key, "dashboard:forecast.sponsorDetail.inSeasonBonus");
  const chosen = nextSeasonLedger({ ...forecast, inputs: { ...forecast.inputs, sponsor_source: "contract", sponsor_stage_pool: 16000 } }, 3);
  assert.equal(chosen?.lines[0].details[0].note?.key, "dashboard:forecast.sponsorDetail.contractShort");
  assert.deepEqual(chosen?.lines[0].details[2].display?.params, { amount: 16000 });
  assert.equal(nextSeasonLedger({ ...forecast, inputs: { ...forecast.inputs, sponsor_source: "contract" } }, 3)?.lines[0].badge, undefined);
  assert.equal(nextSeasonLedger({ ...forecast, projected_net: null }, 3), null, "uden netto ingen prognose");
});
