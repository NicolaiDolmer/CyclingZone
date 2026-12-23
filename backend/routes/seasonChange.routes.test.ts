// #9785: /api/season-change gennem en rigtig express-app. Databasen og login er fakes.
import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { createFakeSupabase } from "../lib/testUtils/fakeSupabase.js";
import { createSeasonChangeRouter } from "./seasonChange.ts";

const NOW = new Date("2026-12-23T12:00:00Z");
const db = (stage: string | null, options = {}) => createFakeSupabase({
  app_config: [
    { key: "season_transition_planned_at", value: "2026-12-26T16:00:00.000Z" },
    ...(stage ? [{ key: "season_change_page_9785", value: stage }] : []),
  ],
  seasons: [{ id: "s6", number: 6, start_date: "2026-11-30" }],
}, options);

async function serve(t: TestContext, { supabase, tester = false }: { supabase: unknown; tester?: boolean }) {
  const seen = { betaLookups: 0, errors: [] as unknown[] };
  const app = express();
  app.use("/api/season-change", createSeasonChangeRouter({
    supabase: supabase as never,
    requireAuth: (req, res, next) => { if (req.headers.authorization) next(); else res.status(401).json({ error: "unauthorized" }); },
    isViewerBetaTester: async () => { seen.betaLookups += 1; return tester; },
    readLimiter: (_req, _res, next) => next(),
    reportError: (error) => seen.errors.push(error),
    now: () => NOW,
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/season-change`;
  const get = async (path: string, headers: Record<string, string> = { authorization: "Bearer x" }) => {
    const res = await fetch(base + path, { headers });
    return { status: res.status, body: await res.json() };
  };
  return { get, seen };
}

const OPEN = { visible: true, started: false, change_at: "2026-12-26T16:00:00.000Z", from_season: 6, to_season: 7 };

test("slukket: begge opslag siger kun, at der intet er at vise", async (t) => {
  for (const stage of [null, "off"]) {
    const { get } = await serve(t, { supabase: db(stage) });
    assert.deepEqual(await get("/status"), { status: 200, body: { visible: false } });
    assert.deepEqual(await get("/"), { status: 200, body: { visible: false } });
  }
});

test("beta: kun testere ser den, og svaret røber ikke hvorfor", async (t) => {
  assert.deepEqual((await (await serve(t, { supabase: db("beta") })).get("/status")).body, { visible: false });
  assert.deepEqual((await (await serve(t, { supabase: db("beta"), tester: true })).get("/status")).body, OPEN);
});

test("tændt: linjen kræver intet beta-opslag, og siden svarer også uden et hold", async (t) => {
  const { get, seen } = await serve(t, { supabase: db("on") });
  assert.deepEqual((await get("/status")).body, OPEN);
  assert.equal(seen.betaLookups, 0);
  const page = (await get("/")).body as Record<string, unknown>;
  assert.deepEqual([page.visible, page.todo], [true, []]);
});

test("kan sidens kontakt ikke læses, siger siden det og ikke 'intet skifte', og forsiden er bare uden linje", async (t) => {
  const { get, seen } = await serve(t, { supabase: db("on", { errors: { app_config: { select: "nede" } } }) });
  assert.deepEqual(await get("/"), { status: 500, body: { error: "season_change_failed" } });
  assert.equal(seen.errors.length, 1);
  assert.deepEqual(await get("/status"), { status: 200, body: { visible: false } });
});

test("en læsefejl er en fejl og ikke 'intet skifte', og uden login er der intet svar", async (t) => {
  const { get, seen } = await serve(t, { supabase: db("on", { errors: { seasons: { select: "nede" } } }) });
  assert.deepEqual(await get("/status"), { status: 500, body: { error: "season_change_failed" } });
  assert.equal(seen.errors.length, 1);
  assert.equal((await get("/", {})).status, 401);
});
