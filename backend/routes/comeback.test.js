// #5643 · POST /api/season/comeback: auth, flag-gate, fejlkoder og svaret.
// Routeren køres som en rigtig express-app på en tilfældig port (samme mønster som
// api/featureFlagsApi.test.js); service og auth er fakes.
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";

import { createComebackRouter, createRequireAuth, isViewerBetaTester } from "./comeback.js";
import { ComebackError } from "../lib/comebackService.js";
import { AUTH_FAILURE_RESPONSES } from "../lib/authTokenVerification.js";

const passThrough = (_req, _res, next) => next();

async function fixture(t, {
  enabled = true,
  team = { id: "team-a", parked_at: "2026-09-27T20:00:00Z" },
  serviceResult,
  serviceError,
  marketLimiter = passThrough,
} = {}) {
  const calls = { service: [], flag: [], dashboard: [], reported: [] };
  const app = express();
  app.use(express.json());
  app.use("/api/season/comeback", createComebackRouter({
    supabase: { from() { throw new Error("route må ikke læse DB direkte i testen"); } },
    requireAuth: (req, res, next) => {
      if (req.headers.authorization !== "Bearer valid") return res.status(401).json({ error: "Unauthorized" });
      req.user = { id: "user-a" };
      req.team = team;
      return next();
    },
    limiter: marketLimiter,
    dashboardLimiter: passThrough,
    readDashboardComebackFn: async ({ team: currentTeam }) => {
      calls.dashboard.push(currentTeam.id);
      return { completed: true };
    },
    isBetaTester: async () => false,
    isSignupEnabled: async (_supabase, opts) => { calls.flag.push(opts); return enabled; },
    returnParkedTeamFn: async (args) => {
      calls.service.push(args.teamId);
      if (serviceError) throw serviceError;
      return serviceResult ?? {
        returned: true,
        alreadyReturned: false,
        division: 3,
        leagueDivisionId: 12,
        poolLabel: "3B",
        seasonNumber: 4,
        sponsor: { paid: true, amount: 150000 },
      };
    },
    captureExceptionFn: (err) => calls.reported.push(err),
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const { port } = server.address();
  const post = (headers = {}) => fetch(`http://127.0.0.1:${port}/api/season/comeback`, { method: "POST", headers });
  const postDashboard = (headers = {}) => fetch(
    "http://127.0.0.1:" + port + "/api/season/comeback/dashboard", { method: "POST", headers },
  );
  return { post, postDashboard, calls };
}

test("401 uden login, og servicen kaldes ikke", async (t) => {
  const { post, calls } = await fixture(t);
  const res = await post();
  assert.equal(res.status, 401);
  assert.equal(calls.service.length, 0);
});

test("flaget slået fra → 404", async (t) => {
  const { post, calls } = await fixture(t, { enabled: false });
  const res = await post({ Authorization: "Bearer valid" });
  assert.equal(res.status, 404);
  assert.equal(calls.service.length, 0);
});

test("ikke parkeret → 409 not_parked", async (t) => {
  const { post } = await fixture(t, { serviceError: new ComebackError("not_parked", 409) });
  const res = await post({ Authorization: "Bearer valid" });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "not_parked" });
});

test("intet hold → 400", async (t) => {
  const { post, calls } = await fixture(t, { team: null });
  const res = await post({ Authorization: "Bearer valid" });
  assert.equal(res.status, 400);
  assert.equal(calls.service.length, 0);
});

test("200: svaret har den nye division og sponsoren", async (t) => {
  const { post, calls } = await fixture(t);
  const res = await post({ Authorization: "Bearer valid" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.division, 3);
  assert.equal(body.league_division_id, 12);
  assert.equal(body.already_returned, false);
  assert.deepEqual(body.sponsor, { paid: true, amount: 150000 });
  assert.deepEqual(calls.service, ["team-a"]);
  assert.deepEqual(calls.flag, [{ isBetaTester: false }]);
});

test("uventet fejl → 500 og rapporteres", async (t) => {
  const { post, calls } = await fixture(t, { serviceError: new Error("db down") });
  const res = await post({ Authorization: "Bearer valid" });
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: "comeback_failed" });
  assert.equal(calls.reported.length, 1);
});

function authClient(teamResult) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "user-a" } }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => teamResult }) }) }),
  };
}

async function postThroughAuth(t, teamResult) {
  const app = express();
  let reached = null;
  app.post("/x", createRequireAuth({ supabase: authClient(teamResult), setSentryUserFn: () => {} }), (req, res) => {
    reached = { team: req.team };
    res.json({ ok: true });
  });
  const server = app.listen(0);
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/x`, {
    method: "POST",
    headers: { Authorization: "Bearer valid" },
  });
  return { res, reached };
}

test("#7917 createRequireAuth: fejlet holdopslag svarer 503, ikke 'intet hold'", async (t) => {
  const { res, reached } = await postThroughAuth(t, { data: null, error: { message: "<html>522</html>" } });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), AUTH_FAILURE_RESPONSES.teamLookupFailed.body);
  assert.equal(reached, null);
});

test("#7917 createRequireAuth: ingen række endnu er lovligt og når ruten med team null", async (t) => {
  const { res, reached } = await postThroughAuth(t, { data: null, error: null });
  assert.equal(res.status, 200);
  assert.deepEqual(reached, { team: null });
});

test("createRequireAuth: 401 uden Authorization-header", async (t) => {
  const app = express();
  app.post("/x", createRequireAuth({ supabase: { from() { throw new Error("ikke nået"); } } }), (_req, res) => res.json({ ok: true }));
  const server = app.listen(0);
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/x`, { method: "POST" });
  assert.equal(res.status, 401);
});

test("flaget slået fra → 404, også uden hold", async (t) => {
  const { post } = await fixture(t, { enabled: false, team: null });
  const res = await post({ Authorization: "Bearer valid" });
  assert.equal(res.status, 404);
});

test("isViewerBetaTester kaster ved en læsefejl i stedet for at svare 'ikke beta'", async () => {
  const failing = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "boom" } }) }) }) }),
  };
  await assert.rejects(() => isViewerBetaTester(failing, { user: { id: "user-a" } }), /beta lookup/);
  const ok = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: "user", is_beta_tester: true }, error: null }) }) }) }),
  };
  assert.equal(await isViewerBetaTester(ok, { user: { id: "user-a" } }), true);
  assert.equal(await isViewerBetaTester(ok, {}), false);
});

test("createComebackRouter kræver en Supabase-klient", () => {
  assert.throws(() => createComebackRouter({}), /Supabase client is required/);
});

test("Dashboard status works independently of the market limiter and signup flag", async (t) => {
  const { post, postDashboard, calls } = await fixture(t, {
    enabled: false,
    marketLimiter: (_req, res) => res.sendStatus(429),
  });
  const auth = { Authorization: "Bearer valid" };
  assert.equal((await post(auth)).status, 429);
  assert.equal((await postDashboard()).status, 401);
  const response = await postDashboard(auth);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), { comeback: { completed: true } });
  assert.deepEqual(calls.dashboard, ["team-a"]);
  assert.deepEqual(calls.flag, []);
});
