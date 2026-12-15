// #9369 — estimateBatcher: en fejl må ikke give en POST pr. render.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEstimateBatcher,
  type BatchResult,
  failureBackoffMs,
  FAILURE_BACKOFF_BASE_MS,
  FAILURE_BACKOFF_MAX_MS,
} from "./estimateBatcher.ts";

// Manuelt ur + timer, så testen kører synkront og deterministisk.
function harness(responder: (n: number, ids: string[]) => BatchResult) {
  let clock = 1_000_000;
  let queued: (() => void | Promise<void>) | null = null;
  const timers: Array<{ fn: () => void | Promise<void>; ms: number }> = [];
  const posts: string[][] = [];
  const batcher = createEstimateBatcher({
    now: () => clock,
    setTimer: (fn, ms) => { if (ms > 100) { timers.push({ fn, ms }); return 2; } queued = fn; return 1; },
    fetchBatch: async (ids) => { posts.push([...ids]); return responder(posts.length, ids); },
    onSuccess: () => {},
  });
  return {
    posts,
    batcher,
    timers,
    advance: (ms: number) => { clock += ms; },
    async tick() { const fn = queued; queued = null; if (fn) await fn(); },
    // Ét "render": ScoutablePotentiale kalder requestEstimates([id]) pr. række.
    async render(ids: string[]) { batcher.request(ids); await this.tick(); },
  };
}

const ok = (): BatchResult => ({ ok: true, data: { estimates: {} } });
const fail = (): BatchResult => ({ ok: false, data: null });
const limited = (retryAt: number) => (): BatchResult => ({ ok: false, retryAt, data: null });

test("fejl: 50 renders giver ÉN POST, ikke 50", async () => {
  const h = harness(fail);
  for (let i = 0; i < 50; i++) await h.render(["r1", "r2"]);
  assert.equal(h.posts.length, 1);
});

test("429 med retryAt: ingen ny POST før serverens vindue er udløbet", async () => {
  const h = harness(limited(1_000_000 + 60_000));
  await h.render(["r1"]);
  h.advance(30_000);
  for (let i = 0; i < 20; i++) await h.render(["r1"]);
  assert.equal(h.posts.length, 1, "inden for Retry-After-vinduet");
  h.advance(31_000);
  await h.render(["r1"]);
  assert.equal(h.posts.length, 2, "genhentning er mulig når vinduet er udløbet");
});

test("backoff vokser ved gentagne fejl og har loft", () => {
  assert.equal(failureBackoffMs(1), FAILURE_BACKOFF_BASE_MS);
  assert.ok(failureBackoffMs(2) > failureBackoffMs(1));
  assert.equal(failureBackoffMs(50), FAILURE_BACKOFF_MAX_MS);
});

test("genhentning efter backoff lykkes og dedupes derefter", async () => {
  const h = harness((n) => (n === 1 ? fail() : ok()));
  await h.render(["r1"]);
  h.advance(FAILURE_BACKOFF_BASE_MS + 1);
  await h.render(["r1"]);
  assert.equal(h.posts.length, 2);
  for (let i = 0; i < 10; i++) await h.render(["r1"]);
  assert.equal(h.posts.length, 2, "succes dedupes som før");
});

test("succes: samme id hentes kun én gang pr. mount", async () => {
  const h = harness(ok);
  for (let i = 0; i < 30; i++) await h.render(["r1", "r2"]);
  assert.equal(h.posts.length, 1);
});

test("et fejlet id blokerer ikke andre id'er", async () => {
  const h = harness((n) => (n === 1 ? fail() : ok()));
  await h.render(["r1"]);
  await h.render(["r1", "r2"]);
  assert.deepEqual(h.posts, [["r1"], ["r2"]]);
});

test("en bestilling under backoff udskydes til vinduet udløber (ingen ny request()-kald)", async () => {
  const h = harness((n) => (n === 1 ? fail() : ok()));
  await h.render(["r1"]);
  h.batcher.request(["r1"]); // fx en række der remounter under backoff
  assert.equal(h.posts.length, 1);
  assert.equal(h.timers.length, 1, "der er planlagt en genhentning ved vinduets udløb");
  h.advance(FAILURE_BACKOFF_BASE_MS + 1);
  await h.timers[0].fn();
  await h.tick();
  assert.equal(h.posts.length, 2, "hentet uden at kalderen bad igen");
});

test("useScouting bruger batcheren og sletter ikke længere ids ved fejl", () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(dir, "useScouting.js"), "utf8");
  assert.match(src, /createEstimateBatcher\(/);
  assert.doesNotMatch(src, /requestedRef/);
});
