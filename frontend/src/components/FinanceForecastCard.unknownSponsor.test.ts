import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// #8966 source-guard (samme stil som FinanceForecastCard.noUpkeep.test.ts): null
// betyder "kan ikke beregnes". Kortet må ikke gøre det til 0 eller vise en risiko.
const src = readFileSync(new URL("./FinanceForecastCard.jsx", import.meta.url), "utf8");

test("#8966 ukendt netto bliver aldrig til et tal", () => {
  assert.match(src, /const unknownNet = forecast\.projected_net == null;/);
  assert.doesNotMatch(src, /(total_net|ending_balance|projected_net) \?\? 0/);
});

test("#8966 uden et tal er der hverken mærke på dashboardet eller risiko på kortet", () => {
  assert.match(src, /if \(forecast\?\.projected_net == null \|\| forecast\.risk_tier == null\) return null;/);
  assert.equal(src.match(/\{!unknownNet && \(/g)?.length, 1);
});

test("#8966 uden risiko (null) intet mærke, aldrig det gule standardmærke", () => {
  assert.match(src, /\{!unknownNet && forecast\.risk_tier != null && \(/);
});

test("#8966 ukendt saldo: ingen gul risikotekst, ingen prik i flerårstabellen, intet mærke på dashboardet", () => {
  assert.match(src, /\{forecast\.risk_tier != null && \(\s*<p className="text-cz-2 text-xs mt-2 leading-snug">\s*<strong>\{tier\.headline\}/);
  assert.match(src, /row\.projected_net == null \|\| row\.risk_tier == null \? <td \/>/);
  assert.match(src, /if \(forecast\?\.projected_net == null \|\| forecast\.risk_tier == null\) return null;/);
});

test("#8966 parkeret hold: ingen kontraktgaranti, intet bestyrelsestillæg og intet opdigtet sponsorfrafald", () => {
  assert.match(src, /const sponsorParked = forecast\.inputs\?\.sponsor_parked === true;/);
  assert.match(src, /const contractMode = [^;]*&& !sponsorParked;/);
  const parkedBranch = src.slice(src.indexOf("{sponsorParked ? ("), src.indexOf(") : contractMode ? ("));
  assert.match(parkedBranch, /value=\{0\}/);
  assert.match(parkedBranch, /forecast\.sponsorDetail\.parked/);
  assert.doesNotMatch(parkedBranch, /pulloutAmount|boardAmount|grossBase/);
});
