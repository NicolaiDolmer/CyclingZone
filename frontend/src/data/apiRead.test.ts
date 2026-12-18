import test from "node:test";
import assert from "node:assert/strict";
import { createApiRead } from "./apiRead.ts";
import { DataError, rows } from "./apiQuery.ts";
import { createDataRuntime } from "./queryRuntime.ts";
import type { ApiFetchResult } from "../lib/apiFetch.ts";

function setup(answer: () => Promise<ApiFetchResult>) {
  const runtime = createDataRuntime();
  runtime.setViewer("viewer-a");
  const calls: Array<{ url: string; options?: RequestInit; source?: string }> = [];
  const apiRead = createApiRead({
    headers: async () => ({ Authorization: "Bearer token-a" }),
    fetch: async (url, options, ctx) => { calls.push({ url, options, source: ctx?.source }); return answer(); },
  });
  return { runtime, calls, apiRead };
}

test("sends the captured viewer's auth header and Query's abort signal", async () => {
  const { runtime, calls, apiRead } = setup(async () => ({ ok: true, status: 200, data: [{ id: "x" }] }));
  const controller = new AbortController();
  const result = await apiRead(runtime, runtime.scope(), "/api/inbox", rows, { source: "inbox" })({ signal: controller.signal });
  assert.deepEqual(result, [{ id: "x" }]);
  assert.equal((calls[0].options?.headers as Record<string, string>).Authorization, "Bearer token-a");
  assert.equal(calls[0].options?.signal, controller.signal);
  assert.equal(calls[0].source, "inbox");
});

test("public reads send no auth header", async () => {
  const { runtime, calls, apiRead } = setup(async () => ({ ok: true, status: 200, data: [] }));
  await apiRead(runtime, runtime.scope(), "/api/races/1", rows, { auth: false })();
  assert.deepEqual(calls[0].options?.headers, {});
});

test("failures become DataError, never an empty successful list", async () => {
  for (const answer of [
    { ok: false, status: 0, data: null, networkError: true },
    { ok: false, status: 429, data: null, limited: true, retryAt: 1 },
    { ok: false, status: 401, data: null, unauthorized: true },
    { ok: false, status: 500, data: null },
  ]) {
    const { runtime, apiRead } = setup(async () => answer);
    await assert.rejects(apiRead(runtime, runtime.scope(), "/api/x", rows)(), DataError);
  }
});

test("an answer that lands after an account switch is discarded", async () => {
  let release!: (value: ApiFetchResult) => void;
  const { runtime, apiRead } = setup(() => new Promise((resolve) => { release = resolve; }));
  const pending = apiRead(runtime, runtime.scope(), "/api/squad", rows)();
  await new Promise((resolve) => setImmediate(resolve));
  runtime.setViewer("viewer-b");
  release({ ok: true, status: 200, data: [{ id: "previous-account-rider" }] });
  await assert.rejects(pending, { name: "AbortError" });
});

test("an already aborted read never reaches the network", async () => {
  const { runtime, calls, apiRead } = setup(async () => ({ ok: true, status: 200, data: [] }));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(apiRead(runtime, runtime.scope(), "/api/x", rows)({ signal: controller.signal }), { name: "AbortError" });
  assert.equal(calls.length, 0);
});

test("logout clears every cached entry; the next account starts empty", () => {
  const runtime = createDataRuntime();
  runtime.setViewer("viewer-a");
  runtime.setTeam("team-a");
  runtime.client.setQueryData(["private", runtime.scope().generation, "viewer-a", "team-a", "squad:riders"], ["rider-a"]);
  runtime.client.setQueryData(["public", "race:stages", "r1"], ["stage"]);
  runtime.setViewer(null);
  assert.equal(runtime.client.getQueryCache().getAll().length, 0);
  runtime.setViewer("viewer-b");
  assert.equal(runtime.client.getQueryCache().getAll().length, 0);
});

test("switching account without logging out also clears everything", () => {
  const runtime = createDataRuntime();
  runtime.setViewer("viewer-a");
  runtime.client.setQueryData(["private", runtime.scope().generation, "viewer-a", null, "inbox:list"], ["mail-a"]);
  runtime.setViewer("viewer-b");
  assert.equal(runtime.client.getQueryCache().getAll().length, 0);
});
