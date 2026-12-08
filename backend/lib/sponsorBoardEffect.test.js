import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeBoardSponsorEffect } from "./sponsorBoardEffect.js";

// #7928 (W1): tillægget = udbetalingen minus kontraktens eget beløb.
test("#7928: kontrakt-rækken deles i kontrakt + bestyrelsens tillæg", () => {
  const effect = summarizeBoardSponsorEffect([
    { amount: 685_350, metadata: { code: "tx.sponsor.seasonStartContract", params: { base: 571_125, modifier: 1.2 } } },
  ], 6);
  assert.deepEqual(effect, { seasonNumber: 6, contractBase: 571_125, paid: 685_350, bonus: 114_225, pct: 20 });
});

test("#7928: et fradrag giver negativt tillæg og negativ procent", () => {
  const effect = summarizeBoardSponsorEffect([
    { amount: 360_000, metadata: { code: "tx.sponsor.seasonStartContractPullout", params: { base: 400_000, modifier: 0.9 } } },
  ], 5);
  assert.equal(effect.bonus, -40_000);
  assert.equal(effect.pct, -10);
});

test("#7928: rækker uden kontrakt-metadata giver ingen split (intet gættes)", () => {
  assert.equal(summarizeBoardSponsorEffect([{ amount: 500_000, metadata: null }], 6), null);
  assert.equal(summarizeBoardSponsorEffect([], 6), null);
});
