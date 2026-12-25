import test from "node:test";
import assert from "node:assert/strict";
import { createDataRuntime, privateKey } from "./queryRuntime.ts";
import { applyFollow } from "./followCache.ts";

function runtimeFor(viewer: string, watchlist: string[]) {
  const runtime = createDataRuntime();
  runtime.setViewer(viewer);
  runtime.setTeam(`team-${viewer}`);
  runtime.client.setQueryData(privateKey(runtime.scope(), "auctions"), { watchlist: new Set(watchlist) });
  return runtime;
}
const stars = (runtime: ReturnType<typeof runtimeFor>) =>
  [...runtime.client.getQueryData<{ watchlist: Set<string> }>(privateKey(runtime.scope(), "auctions"))!.watchlist];

test("stjernen tilføjes og fjernes i kontoens egen ønskeliste", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const runtime = runtimeFor("a", ["r1"]);
  applyFollow(runtime, "a", "r2", true);
  assert.deepEqual(stars(runtime), ["r1", "r2"]);
  applyFollow(runtime, "a", "r1", false);
  assert.deepEqual(stars(runtime), ["r2"]);
});

test("et tryk fra den forrige konto rører ikke den nye kontos ønskeliste", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const runtime = runtimeFor("b", ["r1"]);
  applyFollow(runtime, "a", "r2", true);
  applyFollow(runtime, "a", "r1", false);
  assert.deepEqual(stars(runtime), ["r1"]);
});
