import test from "node:test";
import assert from "node:assert/strict";
import { QueryObserver } from "@tanstack/react-query";
import { createDataRuntime, privateKey, viewerKey, type DataScope } from "./queryRuntime.ts";
import { LIVE_RESOURCES, isScopeResource, cancelledWithoutData, settledList, sameScopePlaceholder, shouldRefreshComeback } from "./dashboardQueryPolicy.ts";

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function scopedRuntime() {
  const runtime = createDataRuntime();
  runtime.setViewer("viewer-a");
  runtime.setTeam("team-a");
  return runtime;
}

test("the live channel refreshes exactly the legacy loadAll resources of the current scope", async () => {
  const runtime = scopedRuntime();
  const scope = runtime.scope();
  const other: DataScope = { ...scope, viewerId: "viewer-b" };
  const keys = {
    core: privateKey(scope, "dashboard:core", "season-1"),
    team: viewerKey(scope, "team"),
    offers: privateKey(scope, "transfer-offers"),
    listings: privateKey(scope, "transfer-listings"),
    recent: viewerKey(scope, "dashboard:recent-results"),
    strip: privateKey(scope, "dashboard:today-stages"),
    otherViewer: privateKey(other, "dashboard:core", "season-1"),
  };
  for (const key of Object.values(keys)) runtime.client.setQueryData(key, { known: true });
  await runtime.client.invalidateQueries({ predicate: (query) => isScopeResource(query, scope, LIVE_RESOURCES) }, { cancelRefetch: false });
  const invalidated = (key: readonly unknown[]) => runtime.client.getQueryState(key)?.isInvalidated;
  assert.equal(invalidated(keys.core), true);
  assert.equal(invalidated(keys.team), true, "the team row carries the header balance");
  assert.equal(invalidated(keys.offers), true, "the shared offers key is refreshed for both pages");
  assert.equal(invalidated(keys.listings), false, "market listings keep their own freshness");
  assert.equal(invalidated(keys.recent), false, "push modules are not part of the live set");
  assert.equal(invalidated(keys.strip), false, "today's strip has its own minute refresh");
  assert.equal(invalidated(keys.otherViewer), false, "another viewer's entries are never touched");
  runtime.client.clear();
});

test("a failed refresh keeps the known core data and does not raise a page error", async () => {
  const runtime = scopedRuntime();
  const scope = runtime.scope();
  let calls = 0;
  const observer = new QueryObserver(runtime.client, {
    queryKey: privateKey(scope, "dashboard:core", null),
    queryFn: async () => { calls += 1; if (calls > 1) throw new Error("server down"); return { riders: [1, 2] }; },
  });
  const unsubscribe = observer.subscribe(() => {});
  await flush();
  assert.deepEqual(observer.getCurrentResult().data, { riders: [1, 2] });
  await observer.refetch();
  const result = observer.getCurrentResult();
  assert.equal(result.isError, true);
  assert.deepEqual(result.data, { riders: [1, 2] }, "known rows stay visible");
  assert.equal(calls, 2, "no automatic retry");
  unsubscribe();
  runtime.client.clear();
});

test("after a write, only the scope's reads cancelled without data are refetched", async () => {
  const runtime = scopedRuntime();
  const scope = runtime.scope();
  const reads: string[] = [];
  const pendingForever = () => new Promise<never>(() => {});
  const known = new QueryObserver(runtime.client, { queryKey: viewerKey(scope, "dashboard:signup"), queryFn: async () => { reads.push("signup"); return { signed_up: false }; } });
  const stopKnown = known.subscribe(() => {});
  await flush();
  let first = true;
  const cold = new QueryObserver(runtime.client, {
    queryKey: privateKey(scope, "dashboard:auctions"),
    queryFn: async () => { reads.push("auctions"); if (first) { first = false; return pendingForever(); } return []; },
  });
  const stopCold = cold.subscribe(() => {});
  await flush();
  const finish = runtime.beginWrite(scope);
  await flush();
  finish();
  await runtime.client.invalidateQueries({ predicate: (query) => cancelledWithoutData(query, scope) });
  await flush();
  assert.deepEqual(reads, ["signup", "auctions", "auctions"], "the cancelled cold read runs again, the known one does not");
  assert.deepEqual(cold.getCurrentResult().data, []);
  stopKnown();
  stopCold();
  runtime.client.clear();
});

test("the live channel also re-runs the derived next-stage and squad-selection reads", () => {
  assert.equal(LIVE_RESOURCES.has("dashboard:next-stage"), true);
  assert.equal(LIVE_RESOURCES.has("dashboard:squad-selection"), true);
});

test("a parameter change keeps the known value, a scope change never shows another viewer's data", async () => {
  const runtime = scopedRuntime();
  const scope = runtime.scope();
  let release!: (rows: string[]) => void;
  const observer = new QueryObserver<string[]>(runtime.client, {
    queryKey: privateKey(scope, "dashboard:team-race-entries", ["r1"]),
    queryFn: async () => ["r1"],
    gcTime: 0, // a query cleared by the scope reset must not leave a gc timer
    placeholderData: sameScopePlaceholder(scope),
  });
  const stop = observer.subscribe(() => {});
  await flush();
  observer.setOptions({
    queryKey: privateKey(scope, "dashboard:team-race-entries", ["r1", "r2"]),
    queryFn: () => new Promise<string[]>((resolve) => { release = resolve; }),
    gcTime: 0, // a query cleared by the scope reset must not leave a gc timer
    placeholderData: sameScopePlaceholder(scope),
  });
  let result = observer.getCurrentResult();
  assert.deepEqual(result.data, ["r1"], "no skeleton while the new race list is read");
  assert.equal(result.isPlaceholderData, true);
  release(["r1", "r2"]);
  await flush();
  assert.deepEqual(observer.getCurrentResult().data, ["r1", "r2"]);

  runtime.setViewer("viewer-b");
  const next = runtime.scope();
  observer.setOptions({
    queryKey: privateKey(next, "dashboard:team-race-entries", ["r1", "r2"]),
    queryFn: () => new Promise<string[]>(() => {}),
    gcTime: 0, // a query cleared by the scope reset must not leave a gc timer
    placeholderData: sameScopePlaceholder(next),
  });
  result = observer.getCurrentResult();
  assert.equal(result.data, undefined, "the previous viewer's rows are never a placeholder");
  stop();
  runtime.client.clear();
});

test("list modules distinguish unknown, confirmed empty and failed-with-nothing-known", () => {
  const empty: string[] = [];
  assert.equal(settledList({ data: undefined, isError: false }, empty), null, "skeleton while unknown");
  assert.equal(settledList({ data: undefined, isError: true }, empty), empty, "empty state after a failure with nothing known");
  assert.deepEqual(settledList({ data: ["a"], isError: true }, empty), ["a"], "known rows survive a failed refresh");
});

test("comeback status refreshes on own pool completion or season activation and stops at completion", () => {
  assert.equal(LIVE_RESOURCES.has("dashboard:comeback"), false);
  const active = { completed: false };
  const finish = { table: "races", new: { status: "completed", league_division_id: 3, season_id: "s6" } };
  assert.equal(shouldRefreshComeback(active, finish, 3, "s6"), true);
  assert.equal(shouldRefreshComeback(active, finish, 2, "s6"), false);
  assert.equal(shouldRefreshComeback(active, finish, 3, "s7"), false);
  assert.equal(shouldRefreshComeback(active, { ...finish, old: { status: "completed" } }, 3, "s6"), false);
  assert.equal(shouldRefreshComeback(active, { ...finish, new: { ...finish.new, status: "live" } }, 3, "s6"), false);
  const activation = { table: "seasons", new: { id: "s7", status: "active" } };
  assert.equal(shouldRefreshComeback(active, activation, 3, "s6"), true);
  assert.equal(shouldRefreshComeback(active, activation, 3, "s7"), false);
  assert.equal(shouldRefreshComeback({ completed: true }, finish, 3, "s6"), false);
  assert.equal(shouldRefreshComeback({ completed: true }, activation, 3, "s6"), false);
});
