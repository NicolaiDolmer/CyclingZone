import assert from "node:assert/strict";
import test from "node:test";
import { createMidnightSaveGuard, isPreviousDateSettling, PREVIOUS_DATE_SETTLING } from "./trainingMidnightSaveGuard.js";

const client = (answer) => {
  const asked = [];
  return { asked, rpc: async (name, args) => { asked.push([name, args]); return answer; } };
};
const run = async (guard, req) => {
  const res = { code: null, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  let nexted = false;
  await guard(req, res, () => { nexted = true; });
  return { nexted, code: res.code, body: res.body };
};
// 23/12 kl. 00.00.30 dansk tid.
const NOW = new Date("2026-12-22T23:00:30Z");

test("#9435 vagten: spørger databasen for holdet og dagens danske dato", async () => {
  const supabase = client({ data: false, error: null });
  assert.equal(await isPreviousDateSettling(supabase, { teamId: "t1", now: NOW }), false);
  assert.deepEqual(supabase.asked, [["training_previous_date_open", { p_team_id: "t1", p_tick_date: "2026-12-23" }]]);
});

test("#9435 vagten: åben gårsdag giver 409 previous_date_settling; lukket slipper gem igennem", async () => {
  const open = await run(createMidnightSaveGuard({ supabase: client({ data: true, error: null }), now: () => NOW }), { team: { id: "t1" } });
  assert.deepEqual([open.nexted, open.code, open.body], [false, 409, { error: PREVIOUS_DATE_SETTLING, errorCode: PREVIOUS_DATE_SETTLING }]);
  const closed = await run(createMidnightSaveGuard({ supabase: client({ data: false, error: null }), now: () => NOW }), { team: { id: "t1" } });
  assert.deepEqual([closed.nexted, closed.code], [true, null]);
});

test("#9435 vagten: før migrationen venter intet; uden hold intet opslag", async () => {
  for (const code of ["PGRST202", "42883"]) {
    const out = await run(createMidnightSaveGuard({ supabase: client({ data: null, error: { code, message: "missing" } }), now: () => NOW }), { team: { id: "t1" } });
    assert.equal(out.nexted, true, code);
  }
  const supabase = client({ data: true, error: null });
  assert.equal((await run(createMidnightSaveGuard({ supabase, now: () => NOW }), {})).nexted, true);
  assert.equal(supabase.asked.length, 0);
});

test("#9435 vagten: en læsefejl lader intet gem slippe igennem (503) og meldes", async () => {
  const captured = [];
  const out = await run(createMidnightSaveGuard({ supabase: client({ data: null, error: { code: "57014", message: "timeout" } }), now: () => NOW, captureExceptionFn: (e) => captured.push(e.message) }), { team: { id: "t1" } });
  assert.deepEqual([out.nexted, out.code, out.body], [false, 503, { error: "training_state_unavailable" }]);
  assert.match(captured[0], /previous date settling: timeout/);
});
