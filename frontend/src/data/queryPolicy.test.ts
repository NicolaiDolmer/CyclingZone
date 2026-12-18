import test from "node:test";
import assert from "node:assert/strict";
import { DataError } from "./apiQuery.ts";
import { FRESHNESS, queryOptions, shouldRetryRead } from "./queryPolicy.ts";

test("live matches the runtime default, so already migrated pages keep their freshness", () => {
  assert.equal(FRESHNESS.live.staleTime, 30_000);
  assert.equal(FRESHNESS.live.networkRetries, 0);
  assert.ok(FRESHNESS.rare.staleTime > FRESHNESS.live.staleTime);
  assert.equal(FRESHNESS.static.staleTime, Infinity);
  assert.equal(FRESHNESS.static.refetchOnWindowFocus, false);
});

test("only a read that never reached the server is retried, and only once", () => {
  const rare = FRESHNESS.rare;
  assert.equal(shouldRetryRead(rare, 0, new DataError("network")), true);
  assert.equal(shouldRetryRead(rare, 1, new DataError("network")), false);
  for (const kind of ["limited", "unauthorized", "http", "invalid"] as const) {
    assert.equal(shouldRetryRead(rare, 0, new DataError(kind, 500)), false, kind);
  }
  assert.equal(shouldRetryRead(rare, 0, new Error("boom")), false);
  assert.equal(shouldRetryRead(FRESHNESS.live, 0, new DataError("network")), false);
});

test("server renders never arm a finite gc timer (#9389)", () => {
  assert.equal(queryOptions("rare", true).gcTime, Infinity);
  assert.equal(queryOptions("rare", false).gcTime, FRESHNESS.rare.gcTime);
  assert.equal(queryOptions("static", false).retry(0, new DataError("network")), true);
});
