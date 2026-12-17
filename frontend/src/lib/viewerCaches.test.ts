import test from "node:test";
import assert from "node:assert/strict";
import { createViewerCacheRegistry } from "./viewerCaches.ts";

function fakeAuth() {
  let listener: (event: string, session: { user: { id: string } } | null) => void = () => {};
  return {
    auth: { onAuthStateChange(cb: typeof listener) { listener = cb; return { data: { subscription: { unsubscribe() {} } } }; } },
    emit(event: string, id: string | null) { listener(event, id ? { user: { id } } : null); },
  };
}

test("logout, login and a direct switch to another account clear every registered cache", () => {
  const registry = createViewerCacheRegistry();
  const { auth, emit } = fakeAuth();
  let clears = 0;
  registry.register(() => { clears += 1; });
  registry.install(auth);
  emit("INITIAL_SESSION", "user-a");
  assert.equal(clears, 0, "the initial session is the baseline");
  emit("SIGNED_IN", "user-b"); // another account without logging out first
  assert.equal(clears, 1);
  emit("SIGNED_OUT", null);
  assert.equal(clears, 2);
  emit("SIGNED_IN", "user-a");
  assert.equal(clears, 3);
});

test("tab focus and token refresh for the same account keep the caches", () => {
  const registry = createViewerCacheRegistry();
  const { auth, emit } = fakeAuth();
  let clears = 0;
  registry.register(() => { clears += 1; });
  registry.install(auth);
  emit("INITIAL_SESSION", "user-a");
  emit("SIGNED_IN", "user-a");
  emit("TOKEN_REFRESHED", "user-a");
  assert.equal(clears, 0);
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

test("install is idempotent and unregister removes a cache", () => {
  const registry = createViewerCacheRegistry();
  let subscriptions = 0;
  const auth = { onAuthStateChange() { subscriptions += 1; return null; } };
  registry.install(auth);
  registry.install(auth);
  assert.equal(subscriptions, 1);
  const off = registry.register(() => {});
  assert.equal(registry.size(), 1);
  off();
  assert.equal(registry.size(), 0);
});
