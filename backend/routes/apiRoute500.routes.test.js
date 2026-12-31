import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, runInContext } from "node:vm";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const api = read("./api.js");
const fixedNow = Date.parse("2026-01-01T00:00:00Z");

class FixtureDate extends Date {
  constructor(value = fixedNow) { super(value); }
  static now() { return fixedNow; }
}

// Execute the registered handlers and their real helpers without initializing
// api.js, whose module setup loads environment files and creates live clients.
function topLevelBlock(source, opening, closing) {
  const start = source.indexOf(opening);
  assert.notEqual(start, -1, opening);
  const end = source.indexOf("\n" + closing, start);
  assert.notEqual(end, -1, closing);
  return source.slice(start, end + closing.length + 1);
}

function isolatedModule(file) {
  return read(file).replace(/^import\s+[\s\S]*?;\s*(?:\/\/[^\n]*)?$/gm, "").replace(/^export /gm, "");
}

function fixture(method, path, closing, bindings, helperSource = "") {
  const calls = [];
  const events = [];
  const register = (registeredPath, ...handlers) => {
    assert.equal(registeredPath, path);
    calls.push(handlers.at(-1));
  };
  const captureException = (error, context) => events.push({ error, context });
  const context = createContext({
    router: { [method]: register },
    requireAuth() {},
    marketWriteLimiter() {},
    captureException,
    Date: FixtureDate,
    ...bindings(captureException),
  });
  runInContext(helperSource, context);
  runInContext(topLevelBlock(api, "function captureApiRouteError(", "}"), context);
  runInContext(topLevelBlock(api, `router.${method}("${path}"`, closing), context);
  assert.equal(calls.length, 1);

  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = JSON.stringify(payload); },
    set() {},
  };
  return { events, res, handler: calls[0] };
}

test("GET /api/physiology/division-benchmark reports a failed teams lookup once and returns the original 500", async () => {
  const error = new Error("benchmark teams lookup failed");
  const query = {
    select() { return this; },
    eq: (field) => field === "division" ? query : { data: null, error },
  };
  const path = "/physiology/division-benchmark";
  const { events, res, handler } = fixture("get", path, "}));", () => ({
    CACHE_TTL: { physiologyBenchmark: 600_000 },
    supabase: { from(table) { assert.equal(table, "teams"); return query; } },
    process: { env: {}, hrtime: { bigint: () => 0n } },
    Sentry: { addBreadcrumb() {}, captureException() { assert.fail("cache captured the route failure"); } },
  }), isolatedModule("../lib/responseCache.js"));
  await handler({ method: "GET", baseUrl: "/api", route: { path }, query: { division: "1" } }, res);

  assert.equal(res.statusCode, 500);
  assert.equal(res.body, '{"error":"benchmark teams lookup failed"}');
  assert.equal(events.length, 1);
  assert.equal(events[0].error.message, error.message);
  assert.equal(events[0].context.tags.route, path);
  assert.equal(events[0].context.tags.method, "GET");
});

for (const smartSignup of [false, true]) {
  test(`PUT /api/teams/my reports the ${smartSignup ? "smart signup" : "ordinary update"} failure once and returns the original 500`, async () => {
    const error = new Error("team profile storage failed");
    const path = "/teams/my";
    const supabase = { from(table) {
      if (table === "league_divisions") {
        return { select: () => ({ in: () => ({ data: [], error: null }) }) };
      }
      assert.equal(table, "teams");
      return {
        select: () => ({
          eq: () => ({ limit: () => ({ data: [], error: null }) }),
          ilike: () => ({ data: [], error: null }),
        }),
        update: () => ({ eq: () => ({ select: () => ({ single: () => ({ data: null, error }) }) }) }),
      };
    } };
    const { events, res, handler } = fixture("put", path, "});", (captureException) => {
      const noop = () => assert.fail("unexpected provisioning step");
      const engine = createContext({
        sentryCapture: captureException,
        console: { error() {} },
        INITIAL_BALANCE: 1,
        SPONSOR_INCOME_BASE: 1,
        NEW_MANAGER_TIERS: [],
        MANAGER_ENTRY_DIVISION: 4,
        withPoolRetiredColumn: (query) => query(""),
        withSeniorSquadScope: (query) => query((builder) => builder),
        likeEscape: (value) => value,
        createSmartSignupTeam: async () => { throw error; },
        allocateStarterSquadForTeam: noop,
        runAcademyIntakeForTeam: noop,
        isAcademyEnabled: noop,
        reconcileAiTeamsForPool: noop,
        reconcilePoolCalendarOnActivation: noop,
        ensureMidSeasonSponsor: noop,
        ensureMandateForTeamFormation: noop,
      });
      runInContext(isolatedModule("../lib/teamProfileEngine.js"), engine);
      const upsert = runInContext("upsertOwnTeamProfile", engine);
      return {
        supabase,
        upsertOwnTeamProfile: (args) => upsert({
          ...args,
          smartSignupEnabled: async () => smartSignup,
          signupNow: new FixtureDate(),
          bootstrapClock: () => 0,
        }),
        wasTeamProfileErrorReported: runInContext(
          "typeof wasTeamProfileErrorReported === 'function' ? wasTeamProfileErrorReported : undefined", engine,
        ),
      };
    });
    await handler({
      method: "PUT",
      route: { path },
      user: { id: "manager" },
      team: smartSignup ? null : { id: "team", balance: 1, sponsor_income: 1 },
      body: { name: "Example Team", manager_name: "Example Manager" },
    }, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res.body, '{"error":"team profile storage failed"}');
    assert.equal(events.length, 1);
    assert.equal(events[0].error.message, error.message);
    if (smartSignup) {
      assert.equal(events[0].error, error);
      assert.equal(events[0].context.tags.component, "smart-signup-placement");
    } else {
      assert.equal(events[0].context.tags.route, path);
      assert.equal(events[0].context.tags.method, "PUT");
    }
  });
}
