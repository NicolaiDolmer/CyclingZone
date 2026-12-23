import assert from "node:assert/strict";
import test from "node:test";
import { sectionLayout } from "./sectionLayout.ts";

test("rækkenumre: overskriften er 1, og hvert afsnit har sin egen linje før sine rækker", () => {
  const at = sectionLayout([{ rows: 2 }, { rows: 0, empty: "Ingen endnu" }, { rows: 1 }]);
  assert.deepEqual(at.start, [0, 2, 2]);
  assert.deepEqual(at.headIndex, [2, 5, 7]);
  assert.deepEqual([0, 1, 2].map(at.rowIndex), [3, 4, 8]);
  assert.equal(at.total, 8);
});

test("et tomt afsnit uden besked fylder kun sin egen linje", () => {
  const at = sectionLayout([{ rows: 0 }, { rows: 1 }]);
  assert.deepEqual(at.headIndex, [2, 3]);
  assert.equal(at.rowIndex(0), 4);
  assert.equal(at.total, 4);
});
