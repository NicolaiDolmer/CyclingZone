import test from "node:test";
import assert from "node:assert/strict";
import { metrics, readPublicRows, sortRows } from "./publicRows.ts";

const row = { handle: "Draft Alpha", rated: 3, shipped: 2, strong: 1, authored: 0 };
test("public adapter strictly accepts the five-field projection", () => {
  assert.deepEqual(readPublicRows({ rows: [row] }), [row]);
  for (const field of ["email", "user_id", "item_id", "score", "timestamp", "publicAttribution"]) {
    assert.throws(() => readPublicRows({ rows: [{ ...row, [field]: "private" }] }));
  }
  assert.throws(() => readPublicRows({ rows: [row], metadata: {} }));
  assert.throws(() => readPublicRows({ rows: [{ ...row, authored: -1 }] }));
});
test("different managers may share the same public name", () => {
  const namesake = { ...row, rated: 8 };
  assert.deepEqual(readPublicRows({ rows: [row, namesake] }), [row, namesake]);
});
test("each column sorts in both directions and tied handles stay deterministic", () => {
  const other = { ...row, handle: "Draft Beta" };
  for (const key of metrics) {
    const top = { ...row, handle: "Draft Zulu", [key]: row[key] + 1 };
    for (const input of [
      [other, row, top],
      [top, row, other],
    ]) {
      assert.deepEqual(sortRows(input, key, false), [top, row, other]);
      assert.deepEqual(sortRows(input, key, true), [row, other, top]);
    }
  }
});
