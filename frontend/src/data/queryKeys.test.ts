import test from "node:test";
import assert from "node:assert/strict";
import { createDataRuntime } from "./queryRuntime.ts";
import { assertSafeKeyPart, publicKey, queryKeys } from "./queryKeys.ts";

function scopes() {
  const runtime = createDataRuntime();
  runtime.setViewer("viewer-a");
  runtime.setTeam("team-a");
  const a = runtime.scope();
  runtime.setViewer("viewer-b");
  runtime.setTeam("team-b");
  return { a, b: runtime.scope() };
}

test("private keys carry generation and viewer, so two accounts never share an entry", () => {
  const { a, b } = scopes();
  const keyA = queryKeys.squad.riders(a);
  const keyB = queryKeys.squad.riders(b);
  assert.deepEqual(keyA.slice(0, 4), ["private", a.generation, "viewer-a", "team-a"]);
  assert.notDeepEqual(keyA, keyB);
  assert.notEqual(a.generation, b.generation);
});

test("viewer keys leave the team slot empty; the same function always gives the same key", () => {
  const { a } = scopes();
  assert.equal(queryKeys.inbox.list(a)[3], null);
  assert.deepEqual(queryKeys.inbox.thread(a, "t1"), queryKeys.inbox.thread(a, "t1"));
  assert.notDeepEqual(queryKeys.inbox.thread(a, "t1"), queryKeys.inbox.thread(a, "t2"));
});

test("public keys are shared and never carry a viewer", () => {
  assert.deepEqual(queryKeys.race.stages("race-1"), ["public", "race:stages", "race-1"]);
  assert.deepEqual(publicKey("rider:results", "r1", { season: 7 }), ["public", "rider:results", "r1", { season: 7 }]);
});

test("every domain resource has a distinct resource name", () => {
  const { a } = scopes();
  const names = new Set<string>();
  for (const domain of Object.values(queryKeys)) {
    for (const build of Object.values(domain) as Array<(...args: unknown[]) => readonly unknown[]>) {
      const key = build.length === 0 ? build() : build(a);
      const name = String(key[0] === "public" ? key[1] : key[4]);
      assert.ok(!names.has(name), `duplicate resource ${name}`);
      names.add(name);
    }
  }
});

test("tokens and e-mail addresses are refused as key parts", () => {
  const { a } = scopes();
  assert.throws(() => queryKeys.inbox.thread(a, "eyJhbGciOiJIUzI1NiJ9.payload"));
  assert.throws(() => publicKey("x", "someone@example.com"));
  assert.throws(() => publicKey("x", { auth: "Bearer abc" }));
  assert.doesNotThrow(() => assertSafeKeyPart("8f2c1b9e-uuid"));
  assert.doesNotThrow(() => assertSafeKeyPart(42));
});
