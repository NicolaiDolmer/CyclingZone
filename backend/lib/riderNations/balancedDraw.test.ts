import assert from "node:assert/strict";
import test from "node:test";

import { makeRng } from "../fictionalRiderGenerator.js";
import { balancedSequence, quota, systematicCounts } from "./balancedDraw.ts";

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

test("quota: hele tal, der summer til antallet og ligger højst én fra den nøjagtige andel", () => {
  for (const [weights, n] of [[[16, 16, 14, 13, 12, 10, 10, 9], 500], [[1, 1, 1], 100], [[0.2, 5, 0], 7], [[3], 4]] as const) {
    const counts = quota(weights, n);
    assert.equal(sum(counts), n);
    counts.forEach((c, i) => assert.ok(Math.abs(c - (n * weights[i]!) / sum(weights)) < 1, `${weights} ${counts}`));
  }
  assert.deepEqual(quota([1, 1], 0), [0, 0]);
  assert.throws(() => quota([0, 0], 3));
});

test("balancedSequence: hver værdi præcis det rigtige antal gange, og hvert udsnit følger andelene", () => {
  const counts = [53, 52, 47, 43, 40, 33, 34, 28];
  const n = sum(counts);
  for (let seed = 0; seed < 20; seed++) {
    const seq = balancedSequence(counts, makeRng(seed));
    counts.forEach((c, i) => assert.equal(seq.filter((x) => x === i).length, c));
    const seen = counts.map(() => 0);
    seq.forEach((x, t) => {
      seen[x]!++;
      counts.forEach((c, i) => assert.ok(Math.abs(seen[i]! - (c * (t + 1)) / n) < 2, `seed ${seed}, plads ${t}`));
    });
  }
  // Starten er tilfældig, så den største værdi ikke altid får den første plads.
  assert.ok(new Set(Array.from({ length: 20 }, (_, s) => balancedSequence(counts, makeRng(s))[0])).size > 2);
});

test("systematicCounts: lige under eller over det forventede, og små vægte har en reel mulighed", () => {
  const weights = [150, 90, 40, 5, 1, 0.7];
  const n = 60;
  const total = weights.map(() => 0);
  const runs = 4000;
  for (let seed = 0; seed < runs; seed++) {
    const counts = systematicCounts(weights, n, makeRng(seed));
    assert.equal(sum(counts), n);
    counts.forEach((c, i) => {
      assert.ok(Math.abs(c - (n * weights[i]!) / sum(weights)) < 1);
      total[i]! += c;
    });
  }
  weights.forEach((w, i) => {
    const expected = (n * w) / sum(weights);
    assert.ok(Math.abs(total[i]! / runs - expected) < 0.05 + expected * 0.02, `${i}: ${total[i]! / runs} mod ${expected}`);
  });
});
