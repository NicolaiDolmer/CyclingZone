import test from "node:test";
import assert from "node:assert/strict";
import { DataError } from "./apiQuery.ts";
import { queryView } from "./queryView.ts";

test("no answer yet shows the skeleton", () => {
  assert.deepEqual(queryView({ error: null, hasData: false }), { kind: "loading" });
});

test("an error without data always gives the error state (with retry and back)", () => {
  assert.deepEqual(queryView({ error: new DataError("http", 503), hasData: false }), { kind: "error", network: false });
  assert.deepEqual(queryView({ error: new DataError("network"), hasData: false }), { kind: "error", network: true });
  assert.deepEqual(queryView({ error: new Error("boom"), hasData: false }), { kind: "error", network: false });
});

test("429 and 401 without data wait quietly instead of showing an error", () => {
  assert.deepEqual(queryView({ error: new DataError("limited", 429, 9000), hasData: false }), { kind: "waiting" });
  assert.deepEqual(queryView({ error: new DataError("unauthorized", 401), hasData: false }), { kind: "waiting" });
});

test("known data survives a failed background refresh", () => {
  assert.deepEqual(queryView({ error: new DataError("network"), hasData: true }), { kind: "content", refreshFailed: true });
  assert.deepEqual(queryView({ error: null, hasData: true }), { kind: "content", refreshFailed: false });
});

test("an empty answer shows the page's own empty state, never an error", () => {
  assert.deepEqual(queryView({ error: null, hasData: true, isEmpty: true }), { kind: "empty" });
});
