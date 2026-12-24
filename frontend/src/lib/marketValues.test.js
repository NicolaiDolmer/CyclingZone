import { test } from "node:test";
import assert from "node:assert/strict";
import i18n from "i18next";
import {
  SALARY_RATE_PRODUCTION,
  computeBidValueDelta,
  computeValueDeviationPct,
  detectStartPriceTypo,
  formatCz,
  getMinimumAuctionBid,
  getRiderMarketValue,
  getRiderSalary, isSalaryEstimate,
  salaryBoundToValueBound,
} from "./marketValues.js";

async function setLanguage(language) {
  if (!i18n.isInitialized) {
    await i18n.init({
      lng: language,
      fallbackLng: "en",
      resources: {},
      initImmediate: false,
    });
    return;
  }

  await i18n.changeLanguage(language);
}

test("formatCz — følger engelsk tusindseparator", async () => {
  await setLanguage("en");

  assert.equal(formatCz(1234567), "1,234,567 CZ$");
});

test("formatCz — følger dansk tusindseparator", async () => {
  await setLanguage("da");

  assert.equal(formatCz(1234567), "1.234.567 CZ$");
});

test("formatCz — ugyldig værdi bevarer fallback", async () => {
  await setLanguage("en");

  assert.equal(formatCz(null), "-");
  assert.equal(formatCz("ikke-et-tal"), "-");
});

// #1101 cutover: DB-kolonnen market_value er sandheden; fallback = base_value + bonus.
test("getRiderMarketValue — market_value vinder", () => {
  assert.equal(
    getRiderMarketValue({ market_value: 900000, base_value: 100, prize_earnings_bonus: 50000 }),
    900000,
  );
});

test("getRiderMarketValue — base_value + bonus som fallback", () => {
  assert.equal(
    getRiderMarketValue({ base_value: 50000, prize_earnings_bonus: 15000 }),
    65000,
  );
});

test("getRiderMarketValue — uci_points indgår aldrig", () => {
  assert.equal(getRiderMarketValue({ uci_points: 500 }), 1000);
});

// #1309: frossen kontrakt-løn vinder; ellers estimat (6.7% af market_value, E2 strict_fair_v1).
test("getRiderSalary — frossen salary vinder over estimat", () => {
  assert.equal(getRiderSalary({ salary: 12345, base_value: 1000000 }), 12345);
});

// #3989: NULL-salary-estimat = current_production_value × satsen — ikke
// market_value (løn prissætter nutiden, værdi prissætter fremtiden).
test("getRiderSalary — NULL salary → current_production_value × satsen", () => {
  assert.equal(getRiderSalary({ salary: null, current_production_value: 500000 }), Math.round(500000 * SALARY_RATE_PRODUCTION));
  assert.equal(getRiderSalary({ salary: null, current_production_value: 50000 }), Math.round(50000 * SALARY_RATE_PRODUCTION));
});

test("getRiderSalary — markedsværdi påvirker IKKE estimatet (#3989)", () => {
  // Rod-årsagen bag #3986: et ungt talent med enorm markedsværdi men lav
  // nuværende leverance må ikke se dyrere ud end en rytter der leverer det samme.
  const talent = { salary: null, current_production_value: 50000, market_value: 8_000_000, base_value: 8_000_000 };
  const veteran = { salary: null, current_production_value: 50000, market_value: 20_000, base_value: 20_000 };
  assert.equal(getRiderSalary(talent), getRiderSalary(veteran));
});

test("getRiderSalary — salary 0 bevares (gratis kontrakt)", () => {
  assert.equal(getRiderSalary({ salary: 0, base_value: 1000000 }), 0);
});

test("getRiderSalary — NULL salary + NULL current_production_value → fallback 1000 × satsen", () => {
  const fallback = Math.max(1, Math.round(1000 * SALARY_RATE_PRODUCTION));
  assert.equal(getRiderSalary({ salary: null, current_production_value: null }), fallback);
  assert.equal(getRiderSalary({}), fallback);
});

// #1827/#3989: løn-grænse → current_production_value-grænse (invers af satsen) til
// estimat-grenen i server-filteret. Holder filteret konsistent med getRiderSalary
// for de free agents der har salary == NULL.
test("salaryBoundToValueBound — invers af SALARY_RATE_PRODUCTION", () => {
  const bound = Math.round(5000 / SALARY_RATE_PRODUCTION);
  assert.equal(salaryBoundToValueBound(5000), bound);
  assert.equal(salaryBoundToValueBound("5000"), bound);
  assert.equal(salaryBoundToValueBound(0), 0);
});

test("salaryBoundToValueBound — ikke-sat grænse → null (springes over)", () => {
  assert.equal(salaryBoundToValueBound(""), null);
  assert.equal(salaryBoundToValueBound(undefined), null);
  assert.equal(salaryBoundToValueBound(null), null);
  assert.equal(salaryBoundToValueBound("abc"), null);
});

// #2464: bud-vurdering — delta mellem aktuelt bud og estimeret markedsværdi.
test("computeBidValueDelta — bud under vurdering", () => {
  assert.deepEqual(
    computeBidValueDelta(88000, { market_value: 100000 }),
    { pct: 12, direction: "under", value: 100000 },
  );
});

test("computeBidValueDelta — bud over vurdering", () => {
  assert.deepEqual(
    computeBidValueDelta(109000, { market_value: 100000 }),
    { pct: 9, direction: "over", value: 100000 },
  );
});

test("computeBidValueDelta — bud == vurdering → at (0%)", () => {
  assert.deepEqual(
    computeBidValueDelta(100000, { market_value: 100000 }),
    { pct: 0, direction: "at", value: 100000 },
  );
});

test("computeBidValueDelta — lille afvigelse afrundes til 0% → at", () => {
  // 100.400 mod 100.000 = 0,4% → afrundet 0 → "at", ikke en misvisende 0%-over.
  assert.deepEqual(
    computeBidValueDelta(100400, { market_value: 100000 }),
    { pct: 0, direction: "at", value: 100000 },
  );
});

test("computeBidValueDelta — manglende market_value bruger base_value-fallback", () => {
  // getRiderMarketValue: base_value + prize_earnings_bonus (#1101).
  assert.deepEqual(
    computeBidValueDelta(30000, { base_value: 50000, prize_earnings_bonus: 10000 }),
    { pct: 50, direction: "under", value: 60000 },
  );
});

test("computeBidValueDelta — helt værdiløst objekt falder til 1000-fallback", () => {
  assert.deepEqual(
    computeBidValueDelta(2000, {}),
    { pct: 100, direction: "over", value: 1000 },
  );
});

test("computeBidValueDelta — manglende rytter eller ugyldig pris → null", () => {
  assert.equal(computeBidValueDelta(50000, null), null);
  assert.equal(computeBidValueDelta(50000, undefined), null);
  assert.equal(computeBidValueDelta(null, { market_value: 100000 }), null);
  assert.equal(computeBidValueDelta("abc", { market_value: 100000 }), null);
});

test("computeBidValueDelta — bud 0 (ingen bud endnu) giver stadig delta", () => {
  assert.deepEqual(
    computeBidValueDelta(0, { market_value: 100000 }),
    { pct: 100, direction: "under", value: 100000 },
  );
});

// #3184 fair-play/I: tastefejl-værn — begge sager fra fair-play-scan 2026-08-03.
test("detectStartPriceTypo — Tobias Richter-sagen (211.007 → 21.100, ÷10)", () => {
  assert.deepEqual(
    detectStartPriceTypo(21100, { market_value: 211007 }),
    { suspected: true, pattern: "digit_drop_10", suggestedValue: 211007 },
  );
});

test("detectStartPriceTypo — Damien Gauthier-sagen (24.212 → 4.212, foranstillet ciffer mangler)", () => {
  assert.deepEqual(
    detectStartPriceTypo(4212, { market_value: 24212 }),
    { suspected: true, pattern: "missing_leading_digit", suggestedValue: 24212 },
  );
});

test("detectStartPriceTypo — ÷100-ciffer-drop (præcis 2 cifre for lidt)", () => {
  assert.deepEqual(
    detectStartPriceTypo(2110, { market_value: 211007 }),
    { suspected: true, pattern: "digit_drop_100", suggestedValue: 211007 },
  );
});

// #3136: median for ærlige konkurrenceudsatte auktioner er 0,49×, P10 er 0,17× —
// et bevidst lavt-listet salg må IKKE flages, kun mønstre der ligner et ciffer-drop.
test("detectStartPriceTypo — bevidst 0,49× (medianen) flages ikke", () => {
  assert.equal(detectStartPriceTypo(49000, { market_value: 100000 }).suspected, false);
});

test("detectStartPriceTypo — bevidst 0,20× flages ikke (ikke et ciffer-drop-mønster)", () => {
  assert.equal(detectStartPriceTypo(200, { market_value: 1000 }).suspected, false);
});

test("detectStartPriceTypo — pris == værdi flages ikke", () => {
  assert.equal(detectStartPriceTypo(100000, { market_value: 100000 }).suspected, false);
});

test("detectStartPriceTypo — pris over værdi flages ikke", () => {
  assert.equal(detectStartPriceTypo(150000, { market_value: 100000 }).suspected, false);
});

test("detectStartPriceTypo — uden for tolerance (6% fra ÷10-målet) flages ikke", () => {
  // value/10 = 10.000, ±2% tolerance = ±200. 10.600 er 6% fra target → uden for.
  assert.equal(detectStartPriceTypo(10600, { market_value: 100000 }).suspected, false);
});

test("detectStartPriceTypo — inden for tolerance (1% fra ÷10-målet) flages", () => {
  assert.equal(detectStartPriceTypo(10100, { market_value: 100000 }).suspected, true);
});

test("detectStartPriceTypo — ugyldig pris/værdi giver ingen mistanke", () => {
  assert.equal(detectStartPriceTypo(0, { market_value: 100000 }).suspected, false);
  assert.equal(detectStartPriceTypo(-100, { market_value: 100000 }).suspected, false);
  assert.equal(detectStartPriceTypo("abc", { market_value: 100000 }).suspected, false);
  assert.equal(detectStartPriceTypo(1000, {}).suspected, false);
});

// #3191: signeret pct-afvigelse (asking_price vs. vurdering) til transferlistens
// %-filter — modsat computeBidValueDelta (unsigned + direction, til VISNING).
test("computeValueDeviationPct — pris under vurdering giver negativ pct", () => {
  assert.equal(computeValueDeviationPct(80000, { market_value: 100000 }), -20);
});

test("computeValueDeviationPct — pris over vurdering giver positiv pct", () => {
  assert.equal(computeValueDeviationPct(120000, { market_value: 100000 }), 20);
});

test("computeValueDeviationPct — pris == vurdering giver 0", () => {
  assert.equal(computeValueDeviationPct(100000, { market_value: 100000 }), 0);
});

test("computeValueDeviationPct — manglende rytter eller ugyldig pris → null", () => {
  assert.equal(computeValueDeviationPct(50000, null), null);
  assert.equal(computeValueDeviationPct(50000, undefined), null);
  assert.equal(computeValueDeviationPct(null, { market_value: 100000 }), null);
  assert.equal(computeValueDeviationPct("abc", { market_value: 100000 }), null);
});

test("computeValueDeviationPct — pris 0 giver stadig -100%", () => {
  assert.equal(computeValueDeviationPct(0, { market_value: 100000 }), -100);
});

// En estimeret løn ≈ getRiderSalary skal lande inden for grænsen når
// current_production_value ≤ value-bound — round-trip-konsistens mellem filter og visning.
test("salaryBoundToValueBound — round-trip mod getRiderSalary", () => {
  const maxSalary = 5000;
  const valueBound = salaryBoundToValueBound(maxSalary); // 31133
  // En free agent lige under value-grænsen har en vist løn ≤ max (med afrunding).
  const riderAtBound = { salary: null, current_production_value: valueBound };
  assert.ok(getRiderSalary(riderAtBound) <= maxSalary + 1);
  // En free agent over value-grænsen har en vist løn > max.
  const riderAbove = { salary: null, current_production_value: valueBound + 20000 };
  assert.ok(getRiderSalary(riderAbove) > maxSalary);
});

// #9414: serveren afviser et bud på 0, så minimum må aldrig være 0. Samme tabel
// som i backend/lib/auctionRules.test.js.
test("getMinimumAuctionBid er aldrig 0, og ingen andre beløb ændres", () => {
  for (const [price, withoutBid, withBid] of [[0, 1, 1], [1, 1, 2], [50000, 50000, 50001]]) {
    assert.equal(getMinimumAuctionBid(price, { hasActiveBid: false }), withoutBid, `${price} uden bud`);
    assert.equal(getMinimumAuctionBid(price, { hasActiveBid: true }), withBid, `${price} med bud`);
  }
});

// Vist løn for en rytter uden hold: som ved køb, hvis kontrakten er udløbet eller
// ufuldstændig (ejer 24/12). Samme regel som contractRanOut i backendens
// auctionSeasonChange8875.ts, og den følger den aktive sæson.
const wage = (extra) => ({ salary: 900, current_production_value: 10000, team_id: null, contract_end_season: 5, ...extra });
const fresh = getRiderSalary({ salary: null, current_production_value: 10000 });
for (const [name, rider, season, estimated] of [
  ["udløbet", wage(), 6, true],
  ["mangler slut", wage({ contract_end_season: null }), 6, true],
  ["løber i denne sæson", wage({ contract_end_season: 6 }), 6, false],
  ["samme kontrakt efter sæsonskiftet", wage({ contract_end_season: 6 }), 7, true],
  ["gratis kontrakt, der løber", wage({ salary: 0, contract_end_season: 7 }), 6, false],
  ["udløbet, men på hold", wage({ team_id: "t1" }), 6, false],
  ["ukendt sæson", wage(), null, false],
  ["holdet er ikke hentet", wage({ team_id: undefined }), 6, false],
  ["uden gemt løn", wage({ salary: null }), 6, true],
  ["udløbet, men stoppet: han kan ikke købes", wage({ is_retired: true }), 6, false],
]) test(`vist løn, rytter uden hold: ${name}`, () => {
  assert.equal(isSalaryEstimate(rider, season), estimated);
  assert.equal(getRiderSalary(rider, season), estimated ? fresh : rider.salary);
});
