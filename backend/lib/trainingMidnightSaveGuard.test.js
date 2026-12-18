import assert from "node:assert/strict";
import test from "node:test";
import { createMidnightSaveGuard, isPreviousDateSettling, PREVIOUS_DATE_SETTLING } from "./trainingMidnightSaveGuard.js";

// Kontakten tændt fra 22/12, så gårsdagen (22/12) afregnes kl. 24 ved NOW (23/12 00.00.30).
const client = (answer, { flag = { data: { value: "2026-12-22" }, error: null } } = {}) => {
  const asked = [], reads = [];
  const from = (table) => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => { reads.push(table); return typeof flag === "function" ? flag() : flag; } };
    return q;
  };
  return { asked, reads, from, rpc: async (name, args) => { asked.push([name, args]); return answer; } };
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

test("#9435 vagten: uden hold intet opslag", async () => {
  const supabase = client({ data: true, error: null });
  assert.equal((await run(createMidnightSaveGuard({ supabase, now: () => NOW }), {})).nexted, true);
  assert.equal(supabase.asked.length, 0);
});

// Kontrol 18/12 (P1): slukket er præcis som før #9435, uden RPC-kald. Så kan en langsom
// eller fejlende funktion aldrig blokere et gem med kontakten slukket.
test("#9435 vagten: slukket kalder ingen RPC, heller ikke når funktionen ville fejle", async () => {
  const timeout = { data: null, error: { code: "57014", message: "timeout" } };
  for (const flag of [{ data: { value: "off" }, error: null }, { data: null, error: null }]) {
    const supabase = client(timeout, { flag });
    const out = await run(createMidnightSaveGuard({ supabase, now: () => NOW }), { team: { id: "t1" } });
    assert.deepEqual([out.nexted, out.code], [true, null], JSON.stringify(flag));
    assert.equal(supabase.asked.length, 0, "ingen RPC");
  }
  // Tændt, men gårsdagen er før tændingsdatoen: kl. 20-regel, ingen RPC.
  const before = client(timeout, { flag: { data: { value: "2026-12-23" }, error: null } });
  assert.equal(await isPreviousDateSettling(before, { teamId: "t1", now: NOW }), false);
  assert.equal(before.asked.length, 0);
});

// Kontrol 18/12 (P1): tændt er fail-closed. En manglende funktion er ikke "afregnet".
test("#9435 vagten: tændt afviser gem, når funktionen mangler eller kontakten ikke kan læses", async () => {
  for (const code of ["PGRST202", "42883"]) {
    const out = await run(createMidnightSaveGuard({ supabase: client({ data: null, error: { code, message: "missing" } }), now: () => NOW }), { team: { id: "t1" } });
    assert.deepEqual([out.nexted, out.code, out.body], [false, 503, { error: "training_state_unavailable" }], code);
  }
  const unreadable = client({ data: false, error: null }, { flag: { data: null, error: { message: "timeout" } } });
  const out = await run(createMidnightSaveGuard({ supabase: unreadable, now: () => NOW }), { team: { id: "t1" } });
  assert.deepEqual([out.nexted, out.code], [false, 503]);
  assert.equal(unreadable.asked.length, 0);
  const invalid = client({ data: false, error: null }, { flag: { data: { value: null }, error: null } });
  assert.equal((await run(createMidnightSaveGuard({ supabase: invalid, now: () => NOW }), { team: { id: "t1" } })).code, 503);
});

test("#9435 vagten: en læsefejl lader intet gem slippe igennem (503) og meldes", async () => {
  const captured = [];
  const out = await run(createMidnightSaveGuard({ supabase: client({ data: null, error: { code: "57014", message: "timeout" } }), now: () => NOW, captureExceptionFn: (e) => captured.push(e.message) }), { team: { id: "t1" } });
  assert.deepEqual([out.nexted, out.code, out.body], [false, 503, { error: "training_state_unavailable" }]);
  assert.match(captured[0], /previous date settling: timeout/);
});
