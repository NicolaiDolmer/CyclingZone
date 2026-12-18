// #8604: trend-prognosens mærker i prognosisView. Uden mærkerne er læsningen som før.
import test from "node:test";
import assert from "node:assert/strict";

import { prognosisLabelKey, prognosisTitleKey, prognosisViewOf } from "./potentialEstimateDisplay.ts";

test("trend-mærkerne læses, ukendte værdier og bånd ignoreres", () => {
  assert.deepEqual(
    prognosisViewOf({ prognosisView: { hidden: false, value: 72, basis: "trend", learning: true, horizon: "year", band: { lo: 1, hi: 99 } } }),
    { hidden: false, value: 72, basis: "trend", learning: true, horizon: "year" },
  );
  assert.deepEqual(
    prognosisViewOf({ prognosisView: { hidden: false, value: 72, basis: "plan", learning: "yes", horizon: "top" } }),
    { hidden: false, value: 72 },
  );
});

test("tooltip-teksten følger tilstanden; den gamle prognose beholder sin", () => {
  assert.equal(prognosisTitleKey({ hidden: false, value: 61 }), "riders:potentialNumber.prognosisTitle");
  assert.equal(prognosisTitleKey({ hidden: false, value: 61, basis: "trend" }), "riders:potentialNumber.prognosisTrendTitle");
  assert.equal(prognosisTitleKey({ hidden: false, value: 61, basis: "trend", learning: true }), "riders:potentialNumber.prognosisLearningTitle");
  assert.equal(prognosisTitleKey({ hidden: false, value: 61, basis: "trend", horizon: "year" }), "riders:potentialNumber.prognosisNextSeasonTitle");
  assert.equal(prognosisTitleKey({ hidden: true, reason: "pastPeak" }), "riders:potentialNumber.prognosisPastPeakTitle");
  assert.equal(prognosisTitleKey({ hidden: true, reason: "noEstimate" }), "riders:potentialNumber.prognosisNoEstimateTitle");
});

test("#9230: nykøbt rytter og rytter uden træningsdage får hver deres sande tekst", () => {
  const pending = prognosisViewOf({ prognosisView: { hidden: true, reason: "pending" } });
  assert.deepEqual(pending, { hidden: true, reason: "pending" });
  assert.equal(prognosisTitleKey({ hidden: true, reason: "pending" }), "riders:potentialNumber.prognosisPendingTitle");
  const untrained = prognosisViewOf({ prognosisView: { hidden: false, value: 61, basis: "trend", learning: true, untrained: true } });
  assert.deepEqual(untrained, { hidden: false, value: 61, basis: "trend", learning: true, untrained: true });
  assert.equal(prognosisTitleKey({ hidden: false, value: 61, basis: "trend", learning: true, untrained: true }), "riders:potentialNumber.prognosisNormalTitle");
});

test("#9511: forbi toppen hedder tallet bare \"Prognose\"; tooltippen siger næste sæson", () => {
  const year = { hidden: false, value: 61, basis: "trend", learning: true, horizon: "year" } as const;
  assert.equal(prognosisLabelKey(year), "riders:potentialNumber.prognosis");
  assert.equal(prognosisTitleKey(year), "riders:potentialNumber.prognosisNextSeasonTitle");
  assert.equal(prognosisLabelKey({ hidden: false, value: 61, basis: "trend" }), "riders:potentialNumber.prognosis");
  assert.equal(prognosisLabelKey({ hidden: true, reason: "noEstimate" }), "riders:potentialNumber.prognosis");
});
