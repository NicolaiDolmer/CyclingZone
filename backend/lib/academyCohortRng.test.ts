import test from "node:test";
import assert from "node:assert/strict";
import { cohortRng, hashStringToSeed } from "./academyCohortRng.ts";
import { makeRng } from "./fictionalRiderGenerator.js";

const take = (rng: () => number, count: number) => Array.from({ length: count }, rng);

test("uden frø er hvert kulds tal sine egne, og de ligger fra 0 op til 1", () => {
  const first = take(cohortRng(null, "hold-A:uge"), 500);
  const second = take(cohortRng(null, "hold-A:uge"), 500);
  assert.ok([...first, ...second].every((value) => value >= 0 && value < 1));
  assert.equal(new Set([...first, ...second]).size, 1000, "ingen tal går igen");
});

test("med frø er kuldets tal de samme hver gang, og de er de samme som før", () => {
  for (const seed of [0, 1, 3550]) {
    const expected = take(makeRng(((seed >>> 0) ^ hashStringToSeed("hold-A:uge")) >>> 0), 20);
    assert.deepEqual(take(cohortRng(seed, "hold-A:uge"), 20), expected);
  }
  assert.notDeepEqual(take(cohortRng(1, "hold-A:uge"), 5), take(cohortRng(1, "hold-B:uge"), 5));
});
