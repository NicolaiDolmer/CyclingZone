import assert from "node:assert/strict";
import test from "node:test";
import { ensureWatchdog } from "./db-watchdog-reserve.mjs";
import { evaluateApi5xx, emptyState, fetchApi5xxSample } from "./db-watchdog.mjs";

const now = Date.parse("2026-12-21T13:52:00Z");
const at = new Date(now).toISOString();
test("reserve checks history, skips active or successful runs, dispatches main only on a gap", () => {
  const calls = [];
  const recent = { createdAt: "2026-12-21T13:38:00Z", status: "completed", conclusion: "success", event: "schedule" };
  const check = (runs, armed = true) => ensureWatchdog(now, armed, args => {
    if (args[0] === "run") return JSON.stringify(runs);
    calls.push(args);
  });
  assert.equal(check([recent]), "covered");
  assert.equal(check([{...recent, event: "workflow_dispatch", status: "queued", conclusion: null}]), "covered");
  assert.equal(check([], false), "would dispatch");
  assert.equal(calls.length, 0);
  assert.equal(check([{...recent, createdAt: "2026-12-21T13:37:00Z"}]), "dispatched");
  assert.deepEqual(calls, [["workflow", "run", "db-watchdog.yml", "--repo", "NicolaiDolmer/CyclingZone", "--ref", "main"]]);
  assert.equal(check([{...recent, conclusion: "failure"}]), "dispatched");
  assert.throws(() => check(null));
});

test("522 burst across paths survives cold start and dilution, deduplicates until recovery", async () => {
  const sampleFor = async row => (await fetchApi5xxSample(async () => ({
    ok: true, json: async () => ({result: [row]}),
  }), "test", "test", new Date(now))).sample;
  const burst = await sampleFor({errors: 212, total: 16669, timeouts: "212", paths: "12"});
  const first = evaluateApi5xx(emptyState(), burst, at);
  assert.equal(first.messages[0].kind, "api5xx");
  assert.equal(evaluateApi5xx(first.state, burst, at).messages.length, 0);
  const quiet = evaluateApi5xx(first.state, {errors: 0, total: 100}, at);
  assert.equal(evaluateApi5xx(quiet.state, burst, at).messages.length, 1);
  assert.equal(evaluateApi5xx(quiet.state, {...burst, paths: 1}, at).messages.length, 0);
  assert.equal(await sampleFor({...burst, paths: 213}), null);
});

test("cold 522 followed by 503 does not learn an outage as the baseline", () => {
  const first = evaluateApi5xx(emptyState(), {errors: 100, total: 100, timeouts: 100, paths: 2}, at);
  const stillDown = evaluateApi5xx(first.state, {errors: 100, total: 100}, at);
  assert.equal(stillDown.state.api5xxBaselineRate, null);
  assert.equal(stillDown.state.api5xxActive, true);
  const recovered = evaluateApi5xx(stillDown.state, {errors: 0, total: 100}, at);
  assert.equal(evaluateApi5xx(recovered.state, {errors: 100, total: 100}, at).messages.length, 1);
});
