import test from "node:test";
import assert from "node:assert/strict";
import {
  runEmailDay1Sweep, isSeasonPauseForTeam, copenhagenDate, DAY1_WINDOW_MIN_MS, DAY1_WINDOW_MAX_MS, DASHBOARD_RACE_LIMIT,
} from "./emailDay1Sweep.js";
// #8681: the dashboard's own pause rule, imported here only to hold the
// server's rule to it (the server cannot import frontend code at runtime).
import { pickFirstRaceCardRace } from "../../frontend/src/lib/firstRaceCardModel.js";

const POOL = "pool-1";
const SEASON = "season-1";
// A race the team can still pick a squad for: the default calendar in these
// tests, so every test that is not about the season pause sees a normal season.
const OPEN_RACE = { id: "race-open", name: "A Open", season_id: SEASON, league_division_id: POOL, status: "scheduled", stages: 1, stages_completed: 0 };

// resultTeamIds: team ids that have >=1 race_results row (drives hasResults).
// resultsErrorForTeamIds: team ids where the race_results lookup itself
// throws, to exercise the per-team try/catch isolation.
// #8681 season pause: seasons / races / entries are the rows the pause lookup
// reads; errors names the lookups that fail ("activeSeason", "races",
// "entries", "upcomingSeason"); calls counts every read per lookup.
function makeSupabase(
  teamRows,
  userEmails = {},
  {
    resultTeamIds = [],
    resultsErrorForTeamIds = [],
    seasons = [{ id: SEASON, status: "active", start_date: "2026-07-01" }],
    races = [OPEN_RACE],
    entries = [],
    errors = [],
    calls = {},
  } = {}
) {
  const count = (key) => { calls[key] = (calls[key] ?? 0) + 1; };
  const failure = { data: null, error: { message: "connection reset" } };
  return {
    from(table) {
      if (table === "seasons") {
        let cols = null;
        let status = null;
        let ordered = false;
        const b = {
          select(c) { cols = c; return b; },
          eq(col, val) { assert.equal(col, "status"); status = val; return b; },
          order(col, opts) { assert.equal(col, "start_date"); assert.deepEqual(opts, { ascending: true }); ordered = true; return b; },
          limit: async (n) => {
            const lookup = status === "active" ? "activeSeason" : "upcomingSeason";
            count(lookup);
            // Pin the two reads: the active season by id (at most two rows, to
            // tell "exactly one" apart), the upcoming one by earliest start.
            if (lookup === "activeSeason") assert.deepEqual([cols, n, ordered], ["id", 2, false]);
            else assert.deepEqual([status, cols, n, ordered], ["upcoming", "start_date", 1, true]);
            if (errors.includes(lookup)) return failure;
            let out = seasons.filter((r) => r.status === status);
            if (ordered) out = [...out].sort((a, b2) => String(a.start_date).localeCompare(String(b2.start_date), "en"));
            return { data: out.slice(0, n).map((r) => (cols === "id" ? { id: r.id } : { start_date: r.start_date ?? null })), error: null };
          },
        };
        return b;
      }
      if (table === "races") {
        const eqFilters = {};
        let notCompleted = false;
        const b = {
          select(c) { assert.equal(c, "id, status, stages, stages_completed"); return b; },
          eq(col, val) { eqFilters[col] = val; return b; },
          not(col, op, val) { assert.deepEqual([col, op, val], ["status", "eq", "completed"]); notCompleted = true; return b; },
          order(col) { assert.equal(col, "name"); return b; },
          limit: async (n) => {
            count("races");
            assert.equal(n, DASHBOARD_RACE_LIMIT);
            assert.ok(notCompleted, "completed races are left out, as on the dashboard");
            assert.deepEqual(Object.keys(eqFilters).sort(), ["league_division_id", "season_id"]);
            if (errors.includes("races")) return failure;
            const out = races
              .filter((r) => r.season_id === eqFilters.season_id && r.league_division_id === eqFilters.league_division_id)
              .filter((r) => r.status !== "completed")
              .sort((a, b2) => String(a.name).localeCompare(String(b2.name), "en"))
              .slice(0, n)
              .map((r) => ({ id: r.id, status: r.status, stages: r.stages, stages_completed: r.stages_completed }));
            return { data: out, error: null };
          },
        };
        return b;
      }
      if (table === "race_entries") {
        let teamId = null;
        let raceIds = [];
        const b = {
          select(c) { assert.equal(c, "race_id"); return b; },
          eq(col, val) { assert.equal(col, "team_id"); teamId = val; return b; },
          in(col, vals) { assert.equal(col, "race_id"); raceIds = vals; return b; },
          order() { return b; },
          limit: async () => {
            count("entries");
            if (errors.includes("entries")) return failure;
            const out = entries.filter((e) => e.team_id === teamId && raceIds.includes(e.race_id));
            return { data: out.map((e) => ({ race_id: e.race_id })), error: null };
          },
        };
        return b;
      }
      if (table === "teams") {
        const eqFilters = [];
        let gteFilter = null;
        let lteFilter = null;
        let notNullCol = null;
        const b = {
          select() { return b; },
          eq(col, val) { eqFilters.push([col, val]); return b; },
          gte(col, val) { gteFilter = [col, val]; return b; },
          lte(col, val) { lteFilter = [col, val]; return b; },
          not(col, op, val) { if (op === "is" && val === null) notNullCol = col; return b; },
          order() { return b; },
          range() {
            let out = [...teamRows];
            for (const [col, val] of eqFilters) out = out.filter((r) => (r[col] ?? false) === val);
            if (gteFilter) out = out.filter((r) => r[gteFilter[0]] >= gteFilter[1]);
            if (lteFilter) out = out.filter((r) => r[lteFilter[0]] <= lteFilter[1]);
            if (notNullCol) out = out.filter((r) => r[notNullCol] != null);
            return Promise.resolve({ data: out, error: null });
          },
        };
        return b;
      }
      // #2853: sundhedsrapportens koerselslog. Ikke det disse tests handler om
      // -- accepter skrivningen og kassér den.
      if (table === "email_sweep_runs") return { insert: async () => ({ error: null }) };
      if (table === "users") {
        let userId = null;
        return {
          select() { return this; },
          eq(_col, id) { userId = id; return this; },
          // userEmails values may be a bare email string (language omitted,
          // legacy fixture shape) or { email, language } for the language-
          // selection tests below.
          maybeSingle: async () => {
            const entry = userEmails[userId];
            if (!entry) return { data: null, error: null };
            const data = typeof entry === "string" ? { email: entry } : { email: entry.email, language: entry.language };
            return { data, error: null };
          },
        };
      }
      if (table === "race_results") {
        let teamId = null;
        return {
          // #2853 v2: the #3310/#3912 deep-link columns (race_id, stage_number,
          // imported_at + an order-by) are gone — pin the exact select string
          // so a regression back to the old wide select fails this mock
          // loudly instead of silently ignoring it.
          select(cols) {
            assert.equal(cols, "id");
            return this;
          },
          eq(_col, id) { teamId = id; return this; },
          limit: async () => {
            if (resultsErrorForTeamIds.includes(teamId)) {
              return { data: null, error: { message: "connection reset" } };
            }
            return {
              data: resultTeamIds.includes(teamId) ? [{ id: `result-${teamId}` }] : [],
              error: null,
            };
          },
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };
}

const mk = (id, extra) => ({
  id, name: `Team ${id}`, user_id: `user-${id}`, league_division_id: POOL,
  is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, ...extra,
});

test("targets only teams created 20-30h ago (window edges excluded/included correctly)", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const tooFresh = new Date(now.getTime() - DAY1_WINDOW_MIN_MS + 60 * 60 * 1000).toISOString(); // 19h ago
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString(); // 25h ago
  const tooOld = new Date(now.getTime() - DAY1_WINDOW_MAX_MS - 60 * 60 * 1000).toISOString(); // 31h ago
  const rows = [
    mk("too-fresh", { created_at: tooFresh }),
    mk("in-window", { created_at: inWindow }),
    mk("too-old", { created_at: tooOld }),
  ];
  const supabase = makeSupabase(rows, { "user-in-window": "player@example.com" });
  const sendCalls = [];
  const send = async (args) => { sendCalls.push(args); return { status: "dry_run" }; };

  const result = await runEmailDay1Sweep({ supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret" });

  assert.deepEqual(sendCalls.map((c) => c.teamId), ["in-window"]);
  assert.equal(result.candidates, 1);
});

test("excludes AI/bank/frozen/test-account teams", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [
    mk("human", { created_at: inWindow }),
    mk("ai", { created_at: inWindow, is_ai: true }),
    mk("bank", { created_at: inWindow, is_bank: true }),
    mk("frozen", { created_at: inWindow, is_frozen: true }),
    mk("test", { created_at: inWindow, is_test_account: true }),
  ];
  const supabase = makeSupabase(rows, { "user-human": "human@example.com" });
  const sendCalls = [];
  const send = async (args) => { sendCalls.push(args); return { status: "dry_run" }; };

  const result = await runEmailDay1Sweep({ supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret" });

  assert.deepEqual(sendCalls.map((c) => c.teamId), ["human"]);
  assert.equal(result.candidates, 1);
});

test("dedupeKey is deterministic (day1:<userId>)", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [mk("t1", { created_at: inWindow, user_id: "user-42" })];
  const supabase = makeSupabase(rows, { "user-42": "player@example.com" });
  const sendCalls = [];
  const send = async (args) => { sendCalls.push(args); return { status: "dry_run" }; };

  await runEmailDay1Sweep({ supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret" });

  assert.equal(sendCalls[0].dedupeKey, "day1:user-42");
  assert.equal(sendCalls[0].type, "day1");
});

test("hasResults=true renders the raced-while-away copy for a team with a race_results row", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [mk("t1", { created_at: inWindow, user_id: "user-42" })];
  const supabase = makeSupabase(rows, { "user-42": "player@example.com" }, { resultTeamIds: ["t1"] });
  const sendCalls = [];
  const send = async (args) => { sendCalls.push(args); return { status: "dry_run" }; };

  await runEmailDay1Sweep({ supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret" });

  assert.equal(sendCalls[0].subject, "Day 1: your riders have already raced");
  assert.ok(sendCalls[0].html.includes("raced while you were away"));
});

test("hasResults=false renders the truthful no-results-yet copy, never the invented results claim", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [mk("t1", { created_at: inWindow, user_id: "user-42" })];
  const supabase = makeSupabase(rows, { "user-42": "player@example.com" }, { resultTeamIds: [] });
  const sendCalls = [];
  const send = async (args) => { sendCalls.push(args); return { status: "dry_run" }; };

  await runEmailDay1Sweep({ supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret" });

  assert.equal(sendCalls[0].subject, "Day 1: your first race is on the calendar");
  assert.ok(!sendCalls[0].html.includes("raced while you were away"));
});

// ─── #2853 DA follow-up: users.language selects the mail's copy ───────────

test("users.language 'da' renders the Danish day1 copy for both hasResults variants", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [
    mk("has-results", { created_at: inWindow, user_id: "user-hr" }),
    mk("no-results", { created_at: inWindow, user_id: "user-nr" }),
  ];
  const supabase = makeSupabase(
    rows,
    {
      "user-hr": { email: "hr@example.com", language: "da" },
      "user-nr": { email: "nr@example.com", language: "da" },
    },
    { resultTeamIds: ["has-results"] }
  );
  const sendCalls = [];
  const send = async (args) => { sendCalls.push(args); return { status: "dry_run" }; };

  await runEmailDay1Sweep({ supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret" });

  const byTeam = Object.fromEntries(sendCalls.map((c) => [c.teamId, c]));
  assert.equal(byTeam["has-results"].subject, "Dag 1: dine ryttere har allerede kørt");
  assert.equal(byTeam["no-results"].subject, "Dag 1: dit første løb er på kalenderen");
});

test("any users.language other than 'da' (including missing) renders the English day1 copy", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [mk("t1", { created_at: inWindow, user_id: "user-42" })];
  const supabase = makeSupabase(rows, { "user-42": { email: "player@example.com" } }, { resultTeamIds: ["t1"] });
  const sendCalls = [];
  const send = async (args) => { sendCalls.push(args); return { status: "dry_run" }; };

  await runEmailDay1Sweep({ supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret" });

  assert.equal(sendCalls[0].subject, "Day 1: your riders have already raced");
});

test("is a no-op when the flag is not active", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const supabase = makeSupabase([{ id: "should-not-be-queried" }]);
  const send = async () => { throw new Error("send must not be called when flag is inactive"); };

  const result = await runEmailDay1Sweep({ supabase, now, readStage: async () => "off", send });
  assert.deepEqual(result, { candidates: 0, sent: 0, skipped: 0, failed: 0 });
});

test("per-team failures are isolated", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [mk("a", { created_at: inWindow }), mk("b", { created_at: inWindow })];
  const supabase = makeSupabase(rows, { "user-a": "a@example.com", "user-b": "b@example.com" });
  const send = async (args) => {
    if (args.teamId === "a") throw new Error("resend down");
    return { status: "dry_run" };
  };

  const result = await runEmailDay1Sweep({
    supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret", captureExceptionFn: () => {},
  });

  assert.equal(result.candidates, 2);
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
});

test("a failed race_results lookup for one team is isolated (per-team try/catch), other teams still get sent", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [mk("a", { created_at: inWindow }), mk("b", { created_at: inWindow })];
  const supabase = makeSupabase(
    rows,
    { "user-a": "a@example.com", "user-b": "b@example.com" },
    { resultsErrorForTeamIds: ["a"] }
  );
  const sendCalls = [];
  const send = async (args) => { sendCalls.push(args); return { status: "dry_run" }; };
  const capturedErrors = [];

  const result = await runEmailDay1Sweep({
    supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret",
    captureExceptionFn: (err, ctx) => capturedErrors.push({ err, ctx }),
  });

  assert.equal(result.candidates, 2);
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual(sendCalls.map((c) => c.teamId), ["b"]);
  assert.equal(capturedErrors.length, 1);
  assert.match(capturedErrors[0].err.message, /race_results lookup/);
});

test("skips (does not throw) a team whose user has no email on file", async () => {
  const now = new Date("2026-07-20T12:00:00Z");
  const inWindow = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString();
  const rows = [mk("no-email", { created_at: inWindow })];
  const supabase = makeSupabase(rows, {}); // no email registered
  const send = async () => { throw new Error("send must not be called without an email"); };

  const result = await runEmailDay1Sweep({ supabase, now, readStage: async () => "on", send, unsubSecret: "test-secret" });
  assert.equal(result.candidates, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 0);
});

// ─── #8681: season pause ────────────────────────────────────────────────────

const PAUSE_NOW = new Date("2026-12-17T12:00:00Z");
const PAUSE_CREATED = new Date(PAUSE_NOW.getTime() - 25 * 60 * 60 * 1000).toISOString();
const UPCOMING = { id: "season-2", status: "upcoming", start_date: "2027-01-04" };
const ACTIVE = { id: SEASON, status: "active", start_date: "2026-07-01" };
const STAGE_RACE_UNDER_WAY = { id: "race-live", name: "B Tour", season_id: SEASON, league_division_id: POOL, status: "scheduled", stages: 5, stages_completed: 2 };

async function runPauseSweep(rows, emails, options) {
  const sendCalls = [];
  const captured = [];
  const result = await runEmailDay1Sweep({
    supabase: makeSupabase(rows, emails, options),
    now: PAUSE_NOW,
    readStage: async () => "on",
    send: async (args) => { sendCalls.push(args); return { status: "dry_run" }; },
    unsubSecret: "test-secret",
    captureExceptionFn: (err) => captured.push(err),
  });
  return { result, sendCalls, captured };
}

test("season pause rule agrees with the dashboard's first-race card for every status, stage count and entry (#8681)", () => {
  const statuses = ["scheduled", "completed", "cancelled", "live", "", null, undefined];
  const stageCounts = [1, 5, 0, null, undefined];
  const completedCounts = [0, 1, 4, 5, 6, -1, null, undefined];
  const shapes = [];
  for (const status of statuses) {
    for (const stages of stageCounts) {
      for (const stages_completed of completedCounts) shapes.push({ status, stages, stages_completed });
    }
  }
  const dashboardSaysPause = (races, enteredRaceIds) => pickFirstRaceCardRace(races, enteredRaceIds) === null;
  let compared = 0;
  let pauses = 0;
  const check = (races, enteredRaceIds, label) => {
    const expected = dashboardSaysPause(races, enteredRaceIds);
    assert.equal(isSeasonPauseForTeam({ races, enteredRaceIds }), expected, label);
    compared += 1;
    if (expected) pauses += 1;
  };

  // No calendar at all.
  for (const races of [[], null, undefined]) {
    for (const entered of [new Set(), null, undefined]) check(races, entered, `no races: ${JSON.stringify(races)}`);
  }
  // Every single race, entered / not entered / entries unknown.
  for (const shape of shapes) {
    const race = { id: "r1", ...shape };
    for (const entered of [new Set(["r1"]), new Set(), new Set(["other"]), null]) {
      check([race], entered, `one race ${JSON.stringify(shape)} entered=${entered ? [...entered] : entered}`);
    }
  }
  // Every pair, with the team entered in none, the first, the second or both.
  for (const first of shapes) {
    for (const second of shapes) {
      const races = [{ id: "r1", ...first }, { id: "r2", ...second }];
      for (const entered of [new Set(), new Set(["r1"]), new Set(["r2"]), new Set(["r1", "r2"])]) {
        check(races, entered, `pair ${JSON.stringify(first)} + ${JSON.stringify(second)} entered=${[...entered]}`);
      }
    }
  }
  // The comparison has to exercise both answers, or it proves nothing.
  assert.ok(compared > 300000, `compared ${compared} calendars`);
  assert.ok(pauses > 1000 && compared - pauses > 1000, `both answers occur (${pauses} pauses of ${compared})`);
});

test("season pause rule, spelled out: an open race or a stage race the team rides means no pause", () => {
  const open = { id: "a", status: "scheduled", stages: 1, stages_completed: 0 };
  const underWay = { id: "b", status: "scheduled", stages: 5, stages_completed: 2 };
  const finished = { id: "c", status: "scheduled", stages: 5, stages_completed: 5 };
  assert.equal(isSeasonPauseForTeam({ races: [], enteredRaceIds: new Set() }), true, "empty calendar");
  assert.equal(isSeasonPauseForTeam({ races: [open], enteredRaceIds: new Set() }), false, "a race to pick a squad for");
  assert.equal(isSeasonPauseForTeam({ races: [underWay], enteredRaceIds: new Set(["b"]) }), false, "under way and the team rides it");
  assert.equal(isSeasonPauseForTeam({ races: [underWay], enteredRaceIds: new Set() }), true, "under way without the team");
  assert.equal(isSeasonPauseForTeam({ races: [finished], enteredRaceIds: new Set(["c"]) }), true, "all stages raced");
  assert.equal(isSeasonPauseForTeam({ races: [{ id: "d", status: "cancelled", stages: 1, stages_completed: 0 }], enteredRaceIds: new Set(["d"]) }), true, "a cancelled race is not on the calendar");
});

test("no race on the calendar and a known next season: the pause mail with the season's start date, EN and DA", async () => {
  const rows = [mk("en", { created_at: PAUSE_CREATED }), mk("da", { created_at: PAUSE_CREATED })];
  const { result, sendCalls } = await runPauseSweep(
    rows,
    { "user-en": "en@example.com", "user-da": { email: "da@example.com", language: "da" } },
    { seasons: [ACTIVE, UPCOMING], races: [] },
  );
  assert.equal(result.sent, 2);
  const byTeam = Object.fromEntries(sendCalls.map((c) => [c.teamId, c]));
  assert.equal(byTeam.en.subject, "Day 1: get your team ready");
  assert.ok(byTeam.en.text.includes("The next season starts on Monday, January 4,"));
  assert.ok(byTeam.en.html.includes("Team en is ready. The next season starts on Monday, January 4, and your first race shows up on your dashboard as soon as it is on the calendar."));
  assert.ok(!byTeam.en.html.includes("first race is on the calendar and runs by itself"), "never the invented calendar claim");
  assert.equal(byTeam.da.subject, "Din første dag: gør holdet klar");
  assert.ok(byTeam.da.text.includes("Team da er klar. Næste sæson starter mandag 4. januar, og dit første løb dukker op på dit dashboard, så snart det er sat i kalenderen."));
  // Same mail type and dedupe key as every other day-1 mail: one per user.
  assert.equal(byTeam.en.type, "day1");
  assert.equal(byTeam.en.dedupeKey, "day1:user-en");
});

test("no race on the calendar and no known next season: the pause mail without a date", async () => {
  for (const seasons of [[ACTIVE], [ACTIVE, { id: "season-2", status: "upcoming", start_date: null }]]) {
    const { sendCalls } = await runPauseSweep(
      [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" }, { seasons, races: [] },
    );
    assert.equal(sendCalls[0].subject, "Day 1: get your team ready", "same subject with or without a date");
    assert.ok(sendCalls[0].text.includes("Team t1 is ready. Your first race shows up on your dashboard as soon as it is on the calendar. Until then"));
    assert.ok(!sendCalls[0].text.includes("The next season starts on"));
  }
});

test("the earliest upcoming season gives the date", async () => {
  const later = { id: "season-3", status: "upcoming", start_date: "2027-06-07" };
  const { sendCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" }, { seasons: [later, ACTIVE, UPCOMING], races: [] },
  );
  assert.equal(sendCalls[0].subject, "Day 1: get your team ready");
  assert.ok(sendCalls[0].text.includes("The next season starts on Monday, January 4,"));
});

test("a race the team can still pick a squad for is no pause, even with a next season planned", async () => {
  const calls = {};
  const { sendCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" }, { seasons: [ACTIVE, UPCOMING], races: [OPEN_RACE], calls },
  );
  assert.equal(sendCalls[0].subject, "Day 1: your first race is on the calendar");
  assert.equal(calls.entries, undefined, "an open race settles it without reading entries");
  assert.equal(calls.upcomingSeason, undefined, "no pause, so the next season is never read");
});

test("a stage race under way is no pause for a team that rides it, and a pause for one that does not", async () => {
  const rows = [mk("rides", { created_at: PAUSE_CREATED }), mk("outside", { created_at: PAUSE_CREATED })];
  const { sendCalls } = await runPauseSweep(
    rows,
    { "user-rides": "rides@example.com", "user-outside": "outside@example.com" },
    { seasons: [ACTIVE, UPCOMING], races: [STAGE_RACE_UNDER_WAY], entries: [{ team_id: "rides", race_id: "race-live" }] },
  );
  const byTeam = Object.fromEntries(sendCalls.map((c) => [c.teamId, c]));
  assert.equal(byTeam.rides.subject, "Day 1: your first race is on the calendar");
  assert.equal(byTeam.outside.subject, "Day 1: get your team ready");
  assert.ok(byTeam.outside.text.includes("The next season starts on Monday, January 4,"));
});

test("only the team's own pool and the active season count as its calendar", async () => {
  const otherPool = { ...OPEN_RACE, id: "race-other-pool", league_division_id: "pool-2" };
  const otherSeason = { ...OPEN_RACE, id: "race-next-season", season_id: "season-2" };
  const completed = { ...OPEN_RACE, id: "race-done", status: "completed", stages_completed: 1 };
  const { sendCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" },
    { seasons: [ACTIVE, UPCOMING], races: [otherPool, otherSeason, completed] },
  );
  assert.equal(sendCalls[0].subject, "Day 1: get your team ready");
  assert.ok(sendCalls[0].text.includes("The next season starts on Monday, January 4,"));
});

test("no single active season: no day-1 mail, since no one trains (kontrol 18/12); a team without a pool reads as a pause", async () => {
  const twoActive = [ACTIVE, { id: "season-x", status: "active", start_date: "2026-08-01" }, UPCOMING];
  for (const seasons of [[UPCOMING], twoActive, []]) {
    const calls = {};
    const { sendCalls } = await runPauseSweep(
      [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" }, { seasons, races: [OPEN_RACE], calls },
    );
    // The pause mail promises daily training that counts in the new season. Without an
    // active season that is not true, so the team gets no mail.
    assert.equal(sendCalls.length, 0, `seasons: ${seasons.map((x) => x.status).join(",") || "none"}`);
    assert.equal(calls.races, undefined, "without an active season there is no calendar to read");
  }
  const calls = {};
  const { sendCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED, league_division_id: null })], { "user-t1": "t1@example.com" },
    { seasons: [ACTIVE, UPCOMING], races: [OPEN_RACE], calls },
  );
  assert.equal(sendCalls[0].subject, "Day 1: get your team ready");
  assert.ok(sendCalls[0].text.includes("The next season starts on Monday, January 4,"));
  assert.equal(calls.races, undefined);
});

test("a team with results gets the results mail in a pause, and the calendar is never read for it", async () => {
  const calls = {};
  const { sendCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" },
    { resultTeamIds: ["t1"], seasons: [ACTIVE, UPCOMING], races: [], calls },
  );
  assert.equal(sendCalls[0].subject, "Day 1: your riders have already raced");
  assert.deepEqual(calls, {});
});

test("the season, the pool's races and the next season are read once per run, not once per team", async () => {
  const calls = {};
  const rows = ["a", "b", "c"].map((id) => mk(id, { created_at: PAUSE_CREATED }));
  rows.push(mk("d", { created_at: PAUSE_CREATED, league_division_id: "pool-2" }));
  const emails = Object.fromEntries(rows.map((r) => [r.user_id, `${r.id}@example.com`]));
  const { result } = await runPauseSweep(rows, emails, { seasons: [ACTIVE, UPCOMING], races: [], calls });
  assert.equal(result.sent, 4);
  assert.deepEqual(calls, { activeSeason: 1, races: 2, upcomingSeason: 1 });
});

test("a failed pause lookup fails that team instead of guessing a variant, and is not remembered", async () => {
  const cases = [
    ["activeSeason", /active season lookup/, { races: [] }],
    ["races", /races lookup/, { races: [] }],
    ["entries", /race_entries lookup/, { races: [STAGE_RACE_UNDER_WAY] }],
    ["upcomingSeason", /upcoming season lookup/, { races: [] }],
  ];
  for (const [lookup, pattern, extra] of cases) {
    const calls = {};
    const rows = [mk("a", { created_at: PAUSE_CREATED }), mk("b", { created_at: PAUSE_CREATED })];
    const { result, sendCalls, captured } = await runPauseSweep(
      rows, { "user-a": "a@example.com", "user-b": "b@example.com" },
      { seasons: [ACTIVE, UPCOMING], errors: [lookup], calls, ...extra },
    );
    assert.equal(sendCalls.length, 0, `${lookup}: no mail is sent on a guess`);
    assert.deepEqual(result, { candidates: 2, sent: 0, skipped: 0, failed: 2 }, lookup);
    assert.equal(captured.length, 2, lookup);
    assert.match(captured[0].message, pattern);
    assert.equal(calls[lookup], 2, `${lookup}: the second team asks again`);
  }
});

test("a team with results is unaffected by a failing pause lookup", async () => {
  const { result, sendCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" },
    { resultTeamIds: ["t1"], errors: ["activeSeason", "races", "entries", "upcomingSeason"] },
  );
  assert.equal(result.sent, 1);
  assert.equal(sendCalls[0].subject, "Day 1: your riders have already raced");
});

// One table for "which day-1 mail does a team get?" (#8681): every variant and
// the condition that picks it, run through the whole sweep, EN and DA.
test("which day-1 variant a team gets: results > open calendar > season pause with or without a date", async () => {
  // Both pause variants share one subject (owner, 17/12 on #9482); the date
  // shows only in the body, so the table checks the body for it.
  const RESULTS = ["Day 1: your riders have already raced", "Dag 1: dine ryttere har allerede kørt"];
  const CALENDAR = ["Day 1: your first race is on the calendar", "Dag 1: dit første løb er på kalenderen"];
  const PAUSE = ["Day 1: get your team ready", "Din første dag: gør holdet klar"];
  const DATE = ["The next season starts on Monday, January 4,", "Næste sæson starter mandag 4. januar,"];
  const NO_DATE = ["Your first race shows up on your dashboard", "Dit første løb dukker op på dit dashboard"];
  const cases = [
    // [label, team has results, calendar races, team's entries, seasons, [EN, DA] subject, [EN, DA] second sentence or null]
    ["results, open calendar", true, [OPEN_RACE], [], [ACTIVE, UPCOMING], RESULTS, null],
    ["results, season pause", true, [], [], [ACTIVE, UPCOMING], RESULTS, null],
    ["no results, open race", false, [OPEN_RACE], [], [ACTIVE, UPCOMING], CALENDAR, null],
    ["no results, rides a stage race under way", false, [STAGE_RACE_UNDER_WAY], ["race-live"], [ACTIVE, UPCOMING], CALENDAR, null],
    ["no results, stage race under way without the team, date known", false, [STAGE_RACE_UNDER_WAY], [], [ACTIVE, UPCOMING], PAUSE, DATE],
    ["no results, empty calendar, date known", false, [], [], [ACTIVE, UPCOMING], PAUSE, DATE],
    ["no results, empty calendar, no upcoming season", false, [], [], [ACTIVE], PAUSE, NO_DATE],
    ["no results, no active season: no mail", false, [OPEN_RACE], [], [UPCOMING], null, null],
  ];
  for (const [label, hasResults, races, enteredRaceIds, seasons, subjects, sentences] of cases) {
    const rows = [mk("en", { created_at: PAUSE_CREATED }), mk("da", { created_at: PAUSE_CREATED })];
    const { sendCalls } = await runPauseSweep(
      rows,
      { "user-en": "en@example.com", "user-da": { email: "da@example.com", language: "da" } },
      {
        resultTeamIds: hasResults ? ["en", "da"] : [],
        seasons,
        races,
        entries: enteredRaceIds.flatMap((raceId) => [{ team_id: "en", race_id: raceId }, { team_id: "da", race_id: raceId }]),
      },
    );
    const byTeam = Object.fromEntries(sendCalls.map((c) => [c.teamId, c]));
    if (!subjects) { assert.equal(sendCalls.length, 0, label); continue; }
    assert.deepEqual({ en: byTeam.en.subject, da: byTeam.da.subject }, { en: subjects[0], da: subjects[1] }, label);
    if (sentences) {
      assert.ok(byTeam.en.text.includes(`Team en is ready. ${sentences[0]}`), `${label}: EN body`);
      assert.ok(byTeam.da.text.includes(`Team da er klar. ${sentences[1]}`), `${label}: DA body`);
      if (sentences === NO_DATE) assert.ok(!byTeam.en.text.includes(DATE[0]) && !byTeam.da.text.includes(DATE[1]), `${label}: no date`);
    }
  }
});

test("a next season whose start date has passed is sent without the date (#8681)", async () => {
  // PAUSE_NOW is 17 December 2026: a start date the day before is in the past.
  const stale = { id: "season-2", status: "upcoming", start_date: "2026-12-16" };
  const { sendCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" }, { seasons: [ACTIVE, stale], races: [] },
  );
  assert.equal(sendCalls[0].subject, "Day 1: get your team ready");
  assert.ok(!sendCalls[0].text.includes("The next season starts on"), "no date in the past");
  assert.ok(sendCalls[0].text.includes("Team t1 is ready. Your first race shows up on your dashboard as soon as it is on the calendar."));

  const today = { id: "season-2", status: "upcoming", start_date: "2026-12-17" };
  const { sendCalls: todayCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" }, { seasons: [ACTIVE, today], races: [] },
  );
  assert.ok(todayCalls[0].text.includes("The next season starts on Thursday, December 17,"), "today still counts");
});

test("the mail with a date carries its no-date version for a retry after the date (kontrol 18/12)", async () => {
  const today = { id: "season-2", status: "upcoming", start_date: "2026-12-17" };
  const { sendCalls } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" }, { seasons: [ACTIVE, today], races: [] },
  );
  const { retryFallback } = sendCalls[0];
  assert.equal(retryFallback.validThrough, "2026-12-17");
  assert.equal(retryFallback.subject, sendCalls[0].subject);
  assert.ok(!retryFallback.text.includes("The next season starts on"));
  assert.ok(!retryFallback.html.includes("The next season starts on"));
  assert.ok(retryFallback.text.includes("Team t1 is ready. Your first race shows up on your dashboard"));
  // Without a date there is nothing to go stale, so no fallback.
  const { sendCalls: noDate } = await runPauseSweep(
    [mk("t1", { created_at: PAUSE_CREATED })], { "user-t1": "t1@example.com" }, { seasons: [ACTIVE], races: [] },
  );
  assert.equal(noDate[0].retryFallback, undefined);
});

test("a pause mail without a date alarms Sentry once per run; with a date it does not (ejer 4/12, kontrol 18/12)", async () => {
  const two = [mk("t1", { created_at: PAUSE_CREATED }), mk("t2", { created_at: PAUSE_CREATED })];
  const emails = { "user-t1": "t1@example.com", "user-t2": "t2@example.com" };
  const stale = { id: "season-2", status: "upcoming", start_date: "2026-12-16" };
  for (const seasons of [[ACTIVE], [ACTIVE, stale]]) {
    const { sendCalls, captured } = await runPauseSweep(two, emails, { seasons, races: [] });
    assert.equal(sendCalls.length, 2);
    assert.equal(captured.length, 1, "one alarm for the run, not one per mail");
    assert.match(captured[0].message, /without a date to 2 team/);
  }
  const { captured } = await runPauseSweep(two, emails, { seasons: [ACTIVE, UPCOMING], races: [] });
  assert.equal(captured.length, 0);
});

test("copenhagenDate reads the calendar day in Copenhagen, not UTC (#8681)", () => {
  assert.equal(copenhagenDate(new Date("2026-12-17T22:59:00Z")), "2026-12-17");
  assert.equal(copenhagenDate(new Date("2026-12-17T23:00:00Z")), "2026-12-18");
  assert.equal(copenhagenDate(new Date("2026-07-20T21:59:00Z")), "2026-07-20");
  assert.equal(copenhagenDate(new Date("2026-07-20T22:00:00Z")), "2026-07-21");
});
