import assert from "node:assert/strict";
import { test } from "node:test";
import { createSmartSignupTeam } from "./smartSignupPlacement.js";

const NOW = new Date("2026-12-08T12:00:00Z");
const base = { userId: "manager", name: "Team", managerName: "Manager", division: 3, balance: 100, sponsorIncome: 100, now: NOW };

test("#9307 P5: normal signup prepares the overflow privately and returns a committed pool", async () => {
  const calls = [];
  const team = { id: "created-team", league_division_id: 17 };
  const expectedOverflow = { seasonId: "season", races: [], aiTeams: [] };
  const result = await createSmartSignupTeam({
    ...base,
    supabase: { rpc: async (method, args) => {
      calls.push({ method, args });
      return { data: calls.length === 1 ? { status: "needs_overflow" } : { status: "placed", created: true, team }, error: null };
    } },
    prepareOverflow: async () => expectedOverflow,
  });
  assert.deepEqual(result, { team, created: true });
  assert.deepEqual(calls.map(call => call.method), ["smart_signup", "smart_signup"]);
  assert.deepEqual(calls.map(call => call.args.p_user_id), ["manager", "manager"]);
  assert.deepEqual(calls.map(call => call.args.p_overflow), [null, expectedOverflow]);
});

test("#9307 P5: a committed retry returns the team without generating another pool", async () => {
  const team = { id: "existing-team", league_division_id: 17 };
  const result = await createSmartSignupTeam({
    ...base,
    supabase: { rpc: async () => ({ data: { status: "placed", created: false, team }, error: null }) },
    prepareOverflow: async () => assert.fail("Cannot plan a pool after a committed placement"),
  });
  assert.deepEqual(result, { team, created: false });
});
