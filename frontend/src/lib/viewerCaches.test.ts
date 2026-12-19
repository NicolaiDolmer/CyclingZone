import test from "node:test";
import assert from "node:assert/strict";
import { createViewerCacheRegistry } from "./viewerCaches.ts";

test("logout, login and a direct switch to another account clear every registered cache", () => {
  const registry = createViewerCacheRegistry();
  let clears = 0;
  registry.register(() => { clears += 1; });
  registry.observe("user-a");
  assert.equal(clears, 0, "the initial session is the baseline");
  registry.observe("user-b"); // another account without logging out first
  assert.equal(clears, 1);
  registry.observe(null);
  assert.equal(clears, 2);
  registry.observe("user-a");
  assert.equal(clears, 3);
});

test("one failing cache never leaves the others filled", () => {
  const errors: unknown[] = [];
  const registry = createViewerCacheRegistry((error) => errors.push(error));
  let cleared = false;
  registry.register(() => { throw new Error("broken"); });
  registry.register(() => { cleared = true; });
  registry.clearAll();
  assert.equal(cleared, true);
  assert.equal(errors.length, 1);
});

test("unregister removes a cache", () => {
  const registry = createViewerCacheRegistry();
  const off = registry.register(() => {});
  assert.equal(registry.size(), 1);
  off();
  assert.equal(registry.size(), 0);
});

test("observe: the first viewer is the baseline, another id clears, the same id does not", () => {
  const registry = createViewerCacheRegistry();
  let clears = 0;
  registry.register(() => { clears += 1; });
  registry.observe("user-a");
  assert.equal(clears, 0);
  registry.observe("user-a");
  assert.equal(clears, 0, "tab focus and token refresh keep the caches");
  registry.observe("user-b");
  assert.equal(clears, 1, "a direct switch to another account clears");
  registry.observe(null);
  assert.equal(clears, 2, "logout clears");
  registry.observe(undefined);
  assert.equal(clears, 2, "undefined counts as logged out, not as a new viewer");
});
