// #9447 · Oekonomis nye Overblik (okon2): den rene regning. Reglen (A1): der
// gaettes aldrig et tal, og mangler et felt, staar linjen ikke.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createForecastRetry,
  forecastRetryDelay,
  FORECAST_RETRY_FALLBACK_MS,
  balanceSeries, lastDayChange, latestRace, nextSeasonLedger, prizeDetails, raceCountOf, thisSeasonLedger,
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

test("seneste doegn: regnes af posteringerne, saldoen foer doegnet plus doegnets posteringer", () => {
  const day = lastDayChange([tx("old", 30, 10, 416000), tx("p1", 20, 62000, 478000), tx("p2", 2, 22000, 500000)], NOW);
  assert.ok(day);
  assert.equal(day.delta, 84000);
  assert.deepEqual(day.postings.map((p) => p.id), ["p2", "p1"]);
});

test("seneste doegn: en postering paa +50 giver +50, aldrig 0 fra en aeldre saldo (kontrol 17/12)", () => {
  const day = lastDayChange([tx("old", 30, 10, 1000), tx("p1", 2, 50, 1050)], NOW);
  assert.equal(day?.delta, 50);
});

test("seneste doegn: ingen linje, naar tallet ikke kan regnes sikkert", () => {
  assert.equal(lastDayChange([tx("p1", 2, 5, 500)], NOW), null, "intet foer doegnet");
  assert.equal(lastDayChange([tx("old", 30, 5, null), tx("p1", 2, 5, 500)], NOW), null, "saldoen foer mangler");
  assert.equal(lastDayChange([tx("old", 30, 5, 495), tx("p1", 2, 5, null)], NOW), null, "saldoen efter mangler");
  assert.equal(lastDayChange([tx("old", 30, 5, 500)], NOW), null, "intet sket i doegnet");
  assert.equal(lastDayChange([tx("old", 30, 5, 1000), tx("p1", 3, 50, 1050), tx("p2", 2, 20, 1100)], NOW), null, "kaeden gaar ikke op: en postering mangler");
});

test("denne saeson: bogfoert loen, divisions-tillaeg og I alt kun fra feltet", () => {
  const s2 = {
    sponsor_season_start: 200000, sponsor_in_season_bonus: 20800, prize: 115000,
    // s2.salary er kontrakternes loen og maa aldrig bruges (#4025).
    salary: -999999, salary_booked: -180000, salary_is_booked: true,
    staff_salary: -24910, upkeep: 0, facility_upkeep: 0, academy_drift: 0, division_adjustment: 0,
  };
  const ledger = thisSeasonLedger({ s2, season: { current_number: 2, next_number: 3 } }, []);
  assert.ok(ledger);
  assert.deepEqual(ledger.lines.map((l) => [l.id, l.amount]), [
    ["sponsor", 220800], ["prize", 115000], ["riderSalary", -180000], ["staffSalary", -24910],
  ]);
  assert.equal(ledger.lines.find((l) => l.id === "riderSalary")?.badge, undefined);
  assert.equal(ledger.total, null, "uden total_to_date eller net_to_date ingen I alt");
  assert.equal(thisSeasonLedger({ season: { current_number: 2 }, s2: { ...s2, total_to_date: 130890 } }, [])?.total, 130890);
  assert.equal(thisSeasonLedger({ season: { current_number: 2 }, s2: { ...s2, net_to_date: 130890 } }, [])?.total, 130890);

  const noWages = thisSeasonLedger({ season: { current_number: 2 }, s2: { ...s2, salary_booked: null, salary_is_booked: false } }, []);
  const salaryLine = noWages?.lines.find((l) => l.id === "riderSalary");
  assert.equal(salaryLine?.amount, null, "null = ingen loen, aldrig 0");
  assert.equal(salaryLine?.valueText, "dashboard:forecast.chip.noWagesBooked");

  const adjusted = thisSeasonLedger({ season: { current_number: 2 }, s2: { ...s2, division_adjustment: 15000, net_to_date: 145890 } }, []);
  assert.ok(adjusted);
  assert.equal(adjusted.lines.find((l) => l.id === "divisionAdjustment")?.amount, 15000);
  assert.equal(adjusted.lines.reduce((sum, l) => sum + (l.amount ?? 0), 0), adjusted.total, "linjerne gaar op i totalen");
});

test("drift: en linje kun, naar summen ikke er 0", () => {
  const s2 = { sponsor_season_start: 1, prize: 0, salary: 0, staff_salary: 0, upkeep: -140000, facility_upkeep: -9000, academy_drift: 0 };
  const running = thisSeasonLedger({ season: { current_number: 2 }, s2 }, [])?.lines.find((l) => l.id === "running");
  assert.equal(running?.amount, -149000);
  assert.equal(running?.details.length, 2);
  assert.equal(thisSeasonLedger({ season: { current_number: 2 }, s2: { ...s2, upkeep: 0, facility_upkeep: 0 } }, [])?.lines.some((l) => l.id === "running"), false);
});

const ptx = (id: string, amount: number, reason: string, race: string | null): FinanceTx => ({
  id, amount, reason_code: reason, race_id: race, created_at: new Date(NOW - H).toISOString(),
});

test("praemier: pr. loeb (stoerst foerst) med rytterne under, een opdeling pr. loeb", () => {
  const breakdown = {
    stages: [{ stage_number: 4, amount: 38000, riders: [{ rider_id: "a", rider_name: "Jens", rank: 1, amount: 38000 }] }],
    classifications: [{ classification: "gc", amount: 24000, riders: [{ rider_id: "b", rider_name: "Bo", rank: 3, amount: 24000 }] }],
  };
  const rows = prizeDetails(
    [ptx("t1", 33000, "race_prize_payout", "r2"), ptx("t2", 38000, "race_prize_payout", "r1"), ptx("t3", 24000, "race_prize_payout", "r1")],
    [
      { id: "1", race_id: "r2", race_name: "Demo Classic", amount: 33000 },
      // To posteringer fra samme loeb har samme opdeling; den maa kun staa een gang.
      { id: "2", race_id: "r1", race_name: "Giro Demo", amount: 38000, prize_breakdown: breakdown },
      { id: "3", race_id: "r1", race_name: "Giro Demo", amount: 24000, prize_breakdown: breakdown },
    ],
    95000,
  );
  assert.deepEqual(rows.map((r) => [r.rawLabel ?? r.label, r.amount, r.level]), [
    ["Giro Demo", 62000, "race"],
    ["finance:ledger.prize.stageWin", 38000, "rider"],
    ["finance:ledger.prize.classificationPlace", 24000, "rider"],
    ["Demo Classic", 33000, "race"],
  ]);
});

test("praemier: samme to aarsagskoder som linjen; bestyrelsens bonus og aeldre poster uden kode er ikke med", () => {
  const rows = prizeDetails(
    [
      ptx("t1", 62000, "race_prize_payout", "r1"),
      ptx("t2", 30000, "season_end_division_bonus", null),
      ptx("t3", 50000, "board_bonus_accepted", null),
      ptx("t4", 9000, "", "r9"),
    ],
    [{ id: "1", race_id: "r1", race_name: "Giro Demo", amount: 62000 }, { id: "9", race_id: "r9", race_name: "Gammelt loeb", amount: 9000 }],
    92000,
  );
  assert.deepEqual(rows.map((r) => [r.rawLabel ?? r.label, r.amount]), [
    ["Giro Demo", 62000],
    ["finance:report.reasonCode.season_end_division_bonus", 30000],
  ]);
  assert.equal(rows.reduce((sum, r) => sum + (r.level === "race" ? r.amount ?? 0 : 0), 0), 92000, "folden giver linjen");
});

test("praemier: giver posteringerne ikke linjens tal, vises ingen fold (aldrig en opdigtet rest)", () => {
  assert.deepEqual(prizeDetails([ptx("t1", 62000, "race_prize_payout", "r1")], [], 92000), []);
  assert.deepEqual(prizeDetails([], [{ id: "1", race_id: "r1", race_name: "Giro Demo", amount: 62000 }], 62000), [], "posteringerne er ikke hentet");
});

test("denne saeson: kontraktloennen for truppen staar i loenfolden under sit eget navn", () => {
  const s2 = { sponsor_season_start: 1, prize: 0, salary: -210000, salary_booked: -180000, staff_salary: 0 };
  const line = thisSeasonLedger({ season: { current_number: 2 }, s2 }, [])?.lines.find((l) => l.id === "riderSalary");
  assert.equal(line?.amount, -180000, "linjen er det bogfoerte");
  assert.deepEqual(line?.details.map((d) => [d.label, d.amount]), [["finance:ledger.contractSalary", -210000]]);
});

test("begge saesoner staar med nummer", () => {
  const s2 = { sponsor_season_start: 1, prize: 0, salary_booked: 0, staff_salary: 0 };
  assert.equal(thisSeasonLedger({ s2, season: { current_number: 12, next_number: 13 } }, [])?.seasonNumber, 12);
  assert.equal(thisSeasonLedger({ s2 }, [])?.seasonNumber, null);
  assert.equal(nextSeasonLedger({ projected_net: 1 }, 13)?.seasonNumber, 13);
});

test("drift pr. loebsdag: Rejse og personale med regnestykket (sats gange dage), ellers divisionen", () => {
  const base = { projected_net: 1, projected_upkeep: -120000 };
  const perDay = nextSeasonLedger({ ...base, inputs: { upkeep_model: "per_race_day", upkeep_per_race_day: 4000, upkeep_race_days: 30 } }, 13);
  const row = perDay?.lines.find((l) => l.id === "running")?.details[0];
  assert.equal(row?.label, "dashboard:forecast.row.travelStaff");
  assert.deepEqual(row?.note, { key: "dashboard:forecast.upkeepDetail.perRaceDay", params: { rate: 4000, days: 30 } });
  const byDivision = nextSeasonLedger({ ...base, inputs: { upkeep_model: "season_start" } }, 13);
  assert.deepEqual(byDivision?.lines.find((l) => l.id === "running")?.details[0].note, { key: "dashboard:forecast.upkeepDetail.byDivision" });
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

test("naeste saeson: ukendt sponsor (#9526) giver streger, aldrig 0 og aldrig et maerke", () => {
  const ledger = nextSeasonLedger({
    projected_sponsor: null, projected_sponsor_base: null, projected_sponsor_variable: null,
    projected_division_adjustment: null, projected_net: null, confidence_low: null, confidence_high: null, risk_tier: null,
    projected_prize: 100000, projected_salary: -200000, projected_staff_salary: -20000,
    inputs: { sponsor_unavailable: true, sponsor_source: "default" },
  }, 13);
  assert.ok(ledger);
  const sponsor = ledger.lines.find((l) => l.id === "sponsor");
  assert.equal(sponsor?.amount, null);
  assert.equal(sponsor?.badge, undefined, "intet maerke ved et ukendt tal");
  assert.equal(sponsor?.valueText, undefined);
  assert.equal(ledger.lines.find((l) => l.id === "divisionAdjustment")?.amount, null);
  assert.equal(ledger.total, null);
  assert.equal(ledger.totalUnknown, true);
  assert.equal(ledger.range, null);
  assert.equal(ledger.tier, null);
  assert.equal(nextSeasonLedger({ projected_net: null }, 13), null, "uden flaget er en manglende netto stadig ingen prognose");
});

// Kontrol af 6fda5967 (17/12): null bliver aldrig 0, ens tidsstempler, afstemte ryttere.
test("seneste doegn: et beloeb paa null bliver aldrig til 0; saa staar ingen linje", () => {
  const nullAmount = { ...tx("p1", 2, 0, 1050), amount: null as unknown as number };
  assert.equal(lastDayChange([tx("old", 30, 10, 1000), nullAmount], NOW), null);
});

test("seneste doegn: posteringer med samme tidsstempel saettes i kaede-raekkefoelge", () => {
  const at = new Date(NOW - 2 * H).toISOString();
  const p1 = { id: "p1", amount: 50, after_balance: 1050, created_at: at };
  const p2 = { id: "p2", amount: 20, after_balance: 1070, created_at: at };
  const day = lastDayChange([tx("old", 30, 10, 1000), p2, p1], NOW);
  assert.equal(day?.delta, 70);
  assert.deepEqual(day?.postings.map((p) => p.id), ["p2", "p1"], "nyeste foerst, efter kaeden");
});

test("praemier: rytterne vises kun, naar de giver loebets udbetalte beloeb; ellers kun loebets sum", () => {
  const breakdown = {
    stages: [{ stage_number: 4, amount: 38000, riders: [{ rider_id: "a", rider_name: "Jens", rank: 1, amount: 38000 }] }],
    classifications: [{ classification: "gc", amount: 24000, riders: [{ rider_id: "b", rider_name: "Bo", rank: 3, amount: 24000 }] }],
  };
  const reconciled = prizeDetails(
    [ptx("t1", 62000, "race_prize_payout", "r1")],
    [{ id: "1", race_id: "r1", race_name: "Giro Demo", amount: 62000, prize_breakdown: breakdown }],
    62000,
  );
  assert.equal(reconciled.filter((r) => r.level === "rider").length, 2);
  const gc = reconciled.find((r) => r.label === "finance:ledger.prize.classificationPlace");
  assert.equal(gc?.params?.classificationKey, "finance:ledger.prize.classification.gc", "Samlet klassement fuldt ud, ingen forkortelse");

  const off = prizeDetails(
    [ptx("t1", 70000, "race_prize_payout", "r1")],
    [{ id: "1", race_id: "r1", race_name: "Giro Demo", amount: 70000, prize_breakdown: breakdown }],
    70000,
  );
  assert.deepEqual(off.map((r) => [r.rawLabel ?? r.label, r.amount, r.level]), [["Giro Demo", 70000, "race"]]);
});

test("denne og naeste saeson: null i praemie, loen og drift giver en streg, aldrig 0", () => {
  const s2 = { sponsor_season_start: 1, prize: null, salary_booked: -1000, staff_salary: null, upkeep: null, facility_upkeep: -500 };
  const lines = thisSeasonLedger({ season: { current_number: 2 }, s2 }, [])?.lines ?? [];
  assert.equal(lines.find((l) => l.id === "prize")?.amount, null);
  assert.equal(lines.find((l) => l.id === "staffSalary")?.amount, null);
  assert.equal(lines.find((l) => l.id === "running")?.amount, null, "en ukendt del giver en ukendt sum");

  const next = nextSeasonLedger({ projected_net: 1, projected_prize: null, projected_salary: null, projected_upkeep: -100 }, 13);
  assert.equal(next?.lines.find((l) => l.id === "prize")?.amount, null);
  assert.equal(next?.lines.find((l) => l.id === "riderSalary")?.amount, null);
});

// Kontrol af f28a0093.
test("seneste doegn: en postering efter det valgte tidspunkt taeller ikke med (+25, ikke +75)", () => {
  const later = { id: "late", amount: 50, after_balance: 1075, created_at: new Date(NOW + 60 * 1000).toISOString() };
  const day = lastDayChange([tx("old", 30, 10, 1000), tx("p1", 2, 25, 1025), later], NOW);
  assert.equal(day?.delta, 25);
  assert.deepEqual(day?.postings.map((p) => p.id), ["p1"]);
});

test("seneste doegn: ankeret er kaedens sidste blandt samtidige posteringer foer doegnet", () => {
  const at = new Date(NOW - 30 * H).toISOString();
  const a1 = { id: "a1", amount: 100, after_balance: 1100, created_at: at };
  const a2 = { id: "a2", amount: -100, after_balance: 1000, created_at: at };
  // Hentet i "forkert" raekkefoelge: a2 (saldo 1000) er kaedens sidste, a1 kom foer.
  const day = lastDayChange([a2, a1, tx("p1", 2, 25, 1025)], NOW);
  assert.equal(day?.delta, 25);
});

test("loebstaelleren: hvert loeb een gang; bonusposter uden loeb taeller ikke", () => {
  assert.equal(raceCountOf([
    { race_id: "r1" }, { race_id: "r1" }, { race_id: "r2" }, { race_id: null }, { race_id: null },
  ]), 2);
  assert.equal(raceCountOf([]), 0);
  assert.equal(raceCountOf(null), 0);
});

test("seneste loeb: loebet med den nyeste post og hele loebets beloeb, ikke kun posten", () => {
  const iso = (h: number) => new Date(NOW - h * H).toISOString();
  const race = latestRace([
    { race_id: "r1", race_name: "Giro Demo", created_at: iso(5), amount: 24000 },
    { race_id: "r2", race_name: "Demo Classic", created_at: iso(10), amount: 33000 },
    { race_id: "r1", race_name: "Giro Demo", created_at: iso(30), amount: 38000 },
    { race_id: null, race_name: null, created_at: iso(1), amount: 30000 },
  ]);
  assert.deepEqual(race, { raceId: "r1", name: "Giro Demo", amount: 62000 });
  assert.equal(latestRace([{ race_id: "r1", created_at: iso(1), amount: null }])?.amount, null, "ukendt beloeb: streg");
  assert.equal(latestRace([{ race_id: null, created_at: iso(1), amount: 5 }]), null, "kun bonus: intet loeb");
});

test("#9479 kontrol af e4c14870: ukendt saeson giver streger, ingen loenforklaring og ingen total", () => {
  const s2 = { sponsor_season_start: 0, sponsor_in_season_bonus: 0, prize: 0, salary_booked: null, salary_is_booked: false, staff_salary: 0, net_to_date: 0 };
  for (const season of [{ current_number: null, next_number: null }, undefined]) {
    const ledger = thisSeasonLedger({ s2, season }, []);
    assert.ok(ledger);
    assert.deepEqual(ledger.lines.map((l) => [l.id, l.amount]), [["sponsor", null], ["prize", null], ["riderSalary", null], ["staffSalary", null]]);
    assert.equal(ledger.lines.some((l) => l.valueText), false, "ingen \"Ingen loen bogfoert\"");
    assert.equal(ledger.total, null);
    assert.equal(ledger.totalUnknown, true);
    assert.equal(ledger.seasonNumber, null);
  }
});

test("#9479 kontrol af d4382897: stab og faciliteter samlet staar under Drift med note, ikke under Loen til stab", () => {
  const forecast = { projected_net: 1000, projected_staff_salary: -24910, projected_upkeep: 0, projected_facility_upkeep: -8000, projected_academy_drift: 0, projected_staff_facilities: -32910 };
  const ledger = nextSeasonLedger(forecast, 3);
  assert.deepEqual(ledger?.lines.find((l) => l.id === "staffSalary")?.details, []);
  const running = ledger?.lines.find((l) => l.id === "running");
  assert.equal(running?.amount, -8000);
  const sum = running?.details.find((d) => d.key === "staffFacilities");
  assert.equal(sum?.amount, -32910);
  assert.equal(sum?.note?.key, "finance:ledger.staffFacilitiesNote");
  const without = nextSeasonLedger({ ...forecast, projected_staff_facilities: null }, 3);
  assert.equal(without?.lines.find((l) => l.id === "running")?.details.some((d) => d.key === "staffFacilities"), false);
});

test("prognose 429: venter til apiFetch' vindue er gaaet; andre svar er ikke begraensede (kontrol af d4382897)", () => {
  assert.equal(forecastRetryDelay({ limited: true, retryAt: 10_000 }, 4_000), 6_050);
  // Kontrol af 53618492: et udloebet vindue giver standardpausen, ikke et kald hvert 50. ms.
  assert.equal(forecastRetryDelay({ limited: true, retryAt: 1_000 }, 4_000), FORECAST_RETRY_FALLBACK_MS);
  assert.equal(forecastRetryDelay({ limited: true, retryAt: 4_000 }, 4_000), FORECAST_RETRY_FALLBACK_MS);
  assert.equal(forecastRetryDelay({ limited: true, retryAt: null }, 4_000), FORECAST_RETRY_FALLBACK_MS);
  assert.equal(forecastRetryDelay({ limited: false }, 4_000), null);
  assert.equal(forecastRetryDelay(null, 4_000), null);
});

function fakeClock() {
  let t = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => { const id = nextId++; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimer: (id: unknown) => { timers.delete(id as number); },
    advance(ms: number) {
      t += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= t) { timers.delete(id); timer.fn(); }
      }
    },
    pending: () => timers.size,
  };
}

test("prognose 429: genforsoeget koerer een gang efter vinduet, og et nyt opslag fjerner det (kontrol af 53618492)", () => {
  const clock = fakeClock();
  const retry = createForecastRetry(clock);
  let calls = 0;
  assert.equal(retry.schedule({ limited: true, retryAt: 5_000 }, () => { calls += 1; }), true);
  assert.equal(retry.schedule({ limited: false }, () => { calls += 1; }), false);
  clock.advance(4_000);
  assert.equal(calls, 0);
  clock.advance(1_100);
  assert.equal(calls, 1);
  assert.equal(clock.pending(), 0);
  retry.schedule({ limited: true, retryAt: null }, () => { calls += 1; });
  retry.cancel();
  clock.advance(FORECAST_RETRY_FALLBACK_MS * 2);
  assert.equal(calls, 1);
});

test("prognose 429: et sent 429 efter unmount starter ingen timer og giver 0 ekstra kald (kontrol af 53618492)", () => {
  const clock = fakeClock();
  const retry = createForecastRetry(clock);
  let calls = 0;
  // Et 429 med en ventende timer, og saa forlades siden: timeren fjernes.
  retry.schedule({ limited: true, retryAt: 5_000 }, () => { calls += 1; });
  retry.dispose();
  assert.equal(clock.pending(), 0);
  // Svaret paa et opslag, der var i gang, kommer foerst nu og er et 429.
  assert.equal(retry.schedule({ limited: true, retryAt: 8_000 }, () => { calls += 1; }), true);
  assert.equal(retry.isAlive(), false);
  assert.equal(clock.pending(), 0);
  clock.advance(60_000);
  assert.equal(calls, 0);
});

test("stab og faciliteter: staar under Loen til stab, naar driften er 0 og der ingen Drift-linje er (kontrol af 53618492)", () => {
  const forecast = { projected_net: 1000, projected_staff_salary: -24910, projected_upkeep: 0, projected_facility_upkeep: 0, projected_academy_drift: 0, projected_staff_facilities: -24910 };
  const ledger = nextSeasonLedger(forecast, 3);
  assert.equal(ledger?.lines.some((l) => l.id === "running"), false);
  const sum = ledger?.lines.find((l) => l.id === "staffSalary")?.details.find((d) => d.key === "staffFacilities");
  assert.equal(sum?.amount, -24910);
  assert.equal(sum?.note?.key, "finance:ledger.staffFacilitiesNote");
});
