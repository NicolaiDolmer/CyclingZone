import test from "node:test";
import assert from "node:assert/strict";
import { metrics, readPublicRows, sortRows } from "./publicRows.ts";

const row = { teamId: 1, handle: "Draft Alpha", rated: 3, shipped: 2, strong: 1, authored: 0 };
test("public adapter strictly accepts the six-field projection", () => {
  assert.deepEqual(readPublicRows({ rows: [row] }), [row]);
  for (const field of ["email", "user_id", "item_id", "score", "timestamp", "publicAttribution"]) {
    assert.throws(() => readPublicRows({ rows: [{ ...row, [field]: "private" }] }));
  }
  assert.throws(() => readPublicRows({ rows: [row], metadata: {} }));
  assert.throws(() => readPublicRows({ rows: [{ ...row, authored: -1 }] }));
});
test("different managers may share the same public name", () => {
  const namesake = { ...row, teamId: 2, rated: 8 };
  assert.deepEqual(readPublicRows({ rows: [row, namesake] }), [row, namesake]);
});
test("each column sorts in both directions and tied handles stay deterministic", () => {
  const other = { ...row, teamId: 3, handle: "Draft Beta" };
  for (const key of metrics) {
    const top = { ...row, teamId: 4, handle: "Draft Zulu", [key]: row[key] + 1 };
    for (const input of [
      [other, row, top],
      [top, row, other],
    ]) {
      assert.deepEqual(sortRows(input, key, false), [top, row, other]);
      assert.deepEqual(sortRows(input, key, true), [row, other, top]);
    }
  }
});

test("manager sorting follows the locale and uses the public team ID for namesakes", () => {
  const withSameName = { ...row, teamId: 2 };
  const last = { ...row, teamId: 3, handle: "Åse" };
  assert.deepEqual(sortRows([last, withSameName, row], "handle", true, "da"), [row, withSameName, last]);
  assert.deepEqual(sortRows([last, withSameName, row], "handle", false, "da"), [last, row, withSameName]);
});
test("rejects unsafe and repeated profile IDs", () => {
  for (const teamId of [0, -1, 1.5, "1/2"]) {
    assert.throws(() => readPublicRows({ rows: [{ ...row, teamId }] }));
  }
  assert.throws(() => readPublicRows({ rows: [row, { ...row, handle: "Other" }] }));
});
