import test from "node:test";
import assert from "node:assert/strict";

import { runStarterSquadHealSweep, HEAL_MIN_AGE_MS } from "./starterSquadHealSweep.js";
import { isOwnerAlert } from "./ownerAlertRouting.js";

// Mock af teams-tabellen for sweep-queryen:
//   select("id, created_at").eq("is_ai", false).is("starter_squad_allocated_at", null)
//     .lt("created_at", cutoff).order().range()
function teamsMock(rows, { missingBootstrapColumns = false } = {}) {
  return {
    from(table) {
      assert.equal(table, "teams", "sweep'en queryer kun teams");
      let isNullCol = null;
      let bootstrapCutoff = null;
      let ltCol = null;
      let ltVal = null;
      const eqFilters = [];
      const b = {
        select() { return b; },
        eq(col, val) { eqFilters.push([col, val]); return b; },
        is(col, val) { if (val === null) isNullCol = col; return b; },
        or(filter) {
          const match = /smart_signup_bootstrap_claimed_at\.lt\.([^)]+)/u.exec(filter);
          assert.ok(match);
          bootstrapCutoff = match[1];
          return b;
        },
        lt(col, val) { ltCol = col; ltVal = val; return b; },
        order() { return b; },
        range() {
          let out = [...rows];
          if (isNullCol) out = out.filter((r) => r[isNullCol] == null);
          if (bootstrapCutoff && missingBootstrapColumns) {
            return Promise.resolve({ data: null, error: { code: "42703", message: "column smart_signup_bootstrap_pending does not exist" } });
          }
          if (bootstrapCutoff) out = out.filter((r) => (r.starter_squad_allocated_at == null && Date.parse(r.created_at) < Date.parse(bootstrapCutoff))
            || (r.smart_signup_bootstrap_pending && Date.parse(r.smart_signup_bootstrap_claimed_at) < Date.parse(bootstrapCutoff)));
          if (ltCol) out = out.filter((r) => r[ltCol] < ltVal);
          // Ikke-seedet is_ai betyder "ægte hold" i disse fixtures (mirror af DB'ens
          // NOT NULL DEFAULT false), så ældre tests behøver ikke sætte feltet.
          for (const [col, val] of eqFilters) out = out.filter((r) => (r[col] ?? false) === val);
          return Promise.resolve({ data: out, error: null });
        },
      };
      return b;
    },
  };
}

test("#1563 sweep: heler markør-NULL hold ældre end alders-guarden, springer friske + markerede over", async () => {
  const now = new Date("2026-06-20T12:00:00Z");
  const old = new Date(now.getTime() - 10 * 60 * 1000).toISOString();   // 10 min — ældre end guarden
  const fresh = new Date(now.getTime() - 1 * 60 * 1000).toISOString();  // 1 min — for nyt (in-flight signup)
  const rows = [
    { id: "stuck-old", created_at: old, starter_squad_allocated_at: null },
    { id: "fresh", created_at: fresh, starter_squad_allocated_at: null },
    { id: "ok", created_at: old, starter_squad_allocated_at: "2026-06-19T00:00:00Z" },
  ];
  const calls = [];
  const allocate = async (_sb, id) => { calls.push(id); return { teamId: id, assigned: 8 }; };

  const res = await runStarterSquadHealSweep({ supabase: teamsMock(rows), now, allocate });

  assert.deepEqual(calls, ["stuck-old"], "kun det gamle markør-NULL hold heales");
  assert.equal(res.candidates, 1);
  assert.equal(res.healed, 1);
  assert.equal(res.failed, 0);
});

// CYCLINGZONE-42: AI-hold får aldrig markøren sat af aiTeamGenerator, så uden
// is_ai-gaten blev hvert nyt AI-hold kandidat — og manager-stien forsøgte at slette
// AI-truppen (prod 27/7: 23 blokerede sletninger i ét tick).
test("CYCLINGZONE-42 sweep: AI-hold er ALDRIG kandidater, uanset markør + alder", async () => {
  const now = new Date("2026-07-28T12:00:00Z");
  const old = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
  const rows = [
    { id: "manager-stuck", created_at: old, is_ai: false, starter_squad_allocated_at: null },
    { id: "ai-fill-1", created_at: old, is_ai: true, starter_squad_allocated_at: null },
    { id: "ai-fill-2", created_at: old, is_ai: true, starter_squad_allocated_at: null },
  ];
  const calls = [];
  const allocate = async (_sb, id) => { calls.push(id); return { teamId: id, assigned: 12 }; };

  const res = await runStarterSquadHealSweep({ supabase: teamsMock(rows), now, allocate });

  assert.deepEqual(calls, ["manager-stuck"], "kun ægte manager-hold heales — AI-hold røres aldrig");
  assert.equal(res.candidates, 1);
  assert.equal(res.healed, 1);
});

test("#1563 sweep: alders-guarden bruger HEAL_MIN_AGE_MS", () => {
  assert.equal(HEAL_MIN_AGE_MS, 5 * 60 * 1000);
});

test("#1563 sweep: per-team fejl isoleres (én fejler, resten heales)", async () => {
  const now = new Date("2026-06-20T12:00:00Z");
  const old = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
  const rows = [
    { id: "a", created_at: old, starter_squad_allocated_at: null },
    { id: "b", created_at: old, starter_squad_allocated_at: null },
  ];
  const allocate = async (_sb, id) => {
    if (id === "a") throw new Error("derive nede");
    return { teamId: id, assigned: 8 };
  };

  const res = await runStarterSquadHealSweep({ supabase: teamsMock(rows), now, allocate });

  assert.equal(res.candidates, 2);
  assert.equal(res.healed, 1, "b blev healet trods a's fejl");
  assert.equal(res.failed, 1);
  assert.equal(res.errors[0].teamId, "a");
});

test("#1563 sweep: et hold der allerede er markeret (skipped) tæller ikke som healed", async () => {
  const now = new Date("2026-06-20T12:00:00Z");
  const old = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
  const rows = [{ id: "raced", created_at: old, starter_squad_allocated_at: null }];
  // allocate returnerer skipped (markør nået mellem query og kald).
  const allocate = async (_sb, id) => ({ teamId: id, skipped: "already-allocated", assigned: 0 });

  const res = await runStarterSquadHealSweep({ supabase: teamsMock(rows), now, allocate });

  assert.equal(res.candidates, 1);
  assert.equal(res.healed, 0, "skipped (ingen reel allokering) tæller ikke som heal");
  assert.equal(res.failed, 0);
});

test("#9307 sweep: reports an old busy signup and continues healing other holds", async () => {
  const now = new Date("2026-12-08T12:00:00Z");
  const old = "2026-12-08T11:50:00Z";
  const claimed = {
    id: "busy-signup", created_at: old, smart_signup_bootstrap_pending: true,
    smart_signup_bootstrap_token: "fixture-token", starter_squad_allocated_at: old,
    smart_signup_bootstrap_claimed_at: old,
  };
  const supabase = teamsMock([
    claimed,
    { ...claimed, id: "fresh-signup", smart_signup_bootstrap_claimed_at: "2026-12-08T11:59:00Z" },
    { id: "next-team", created_at: old },
  ]);
  const rpcCalls = [];
  supabase.rpc = async (name, args) => {
    if (name === "claim_smart_signup_bootstrap_alert") {
      assert.equal(args.p_token, "fixture-token");
      return { data: "alert", error: null };
    }
    rpcCalls.push(args.p_team_id);
    assert.equal(name, "smart_signup_bootstrap");
    assert.equal(args.p_action, "claim");
    return { data: "busy", error: null };
  };

  const captures = [];
  const alerts = [];
  const allocations = [];
  const result = await runStarterSquadHealSweep({
    supabase, now,
    allocate: async (_client, id) => { allocations.push(id); return { assigned: 1 }; },
    captureExceptionFn: (error, context) => captures.push({ error, context }),
    getOpsWebhookFn: async () => "fixture-webhook",
    sendWebhookFn: async (url, payload) => alerts.push({ url, payload }),
  });

  assert.deepEqual(rpcCalls, ["busy-signup"]);
  assert.deepEqual(allocations, ["next-team"]);
  assert.equal(result.busy, 1);
  assert.equal(result.healed, 1);
  assert.equal(result.failed, 0);
  assert.equal(captures.length, 1);
  assert.equal(captures[0].context.extra.teamId, "busy-signup");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].url, "fixture-webhook");
  assert.equal(isOwnerAlert(alerts[0].payload), true);
  assert.match(alerts[0].payload.embeds[0].description, /busy-signup/);
  assert.doesNotMatch(JSON.stringify(alerts), /fixture-token/);
});

test("#9307 sweep: keeps healing before the signup migration is applied", async () => {
  const calls = [];
  const result = await runStarterSquadHealSweep({
    supabase: teamsMock([{ id: "legacy", created_at: "2026-12-08T11:50:00Z" }], {
      missingBootstrapColumns: true,
    }),
    now: new Date("2026-12-08T12:00:00Z"),
    allocate: async (_client, id) => { calls.push(id); return { assigned: 1 }; },
  });
  assert.deepEqual(calls, ["legacy"]);
  assert.deepEqual(result, { candidates: 1, healed: 1, busy: 0, failed: 0, errors: [] });
});
