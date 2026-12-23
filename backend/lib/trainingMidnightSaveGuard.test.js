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
test("#9435 vagten: tændt afviser gem, når funktionen mangler", async () => {
  for (const code of ["PGRST202", "42883"]) {
    const out = await run(createMidnightSaveGuard({ supabase: client({ data: null, error: { code, message: "missing" } }), now: () => NOW }), { team: { id: "t1" } });
    assert.deepEqual([out.nexted, out.code, out.body], [false, 503, { error: "training_state_unavailable" }], code);
  }
});

// #9588 punkt 1 (Opus-dom 18/12): kan kontakten ikke læses, må et gem ikke ændre gårsdagens
// plan. Før slap gemmet igennem, fordi et fejlet opslag lignede en manglende række.
const TIMEOUT = { data: null, error: { code: "57014", message: "timeout" } };
const WAIT = [false, 409, { error: PREVIOUS_DATE_SETTLING, errorCode: PREVIOUS_DATE_SETTLING }];

test("#9588 vagten: kan kontakten ikke læses, venter gemmet med den kendte besked, og fejlen meldes", async () => {
  const captured = [];
  for (const flag of [TIMEOUT, { data: { value: "22-12-2026" }, error: null }, { data: { value: true }, error: null }, { data: { value: null }, error: null }]) {
    captured.length = 0;
    const supabase = client({ data: false, error: null }, { flag });
    const out = await run(createMidnightSaveGuard({ supabase, now: () => NOW, captureExceptionFn: (e) => captured.push(e.message) }), { team: { id: "t1" } });
    assert.deepEqual([out.nexted, out.code, out.body], WAIT, JSON.stringify(flag));
    assert.equal(captured.length, 1, "meldes én gang");
    assert.match(captured[0], /training_midnight_from/);
    assert.equal(supabase.asked.length, 0);
  }
});

test("#9588 vagten: læsningen prøves igen, både i samme gem og ved næste gem", async () => {
  // Første læsning fejler, den næste lykkes: databasen afgør det som normalt.
  let reads = 0;
  const once = client({ data: false, error: null }, { flag: () => (++reads === 1 ? TIMEOUT : { data: { value: "2026-12-22" }, error: null }) });
  assert.equal((await run(createMidnightSaveGuard({ supabase: once, now: () => NOW }), { team: { id: "t1" } })).nexted, true);
  assert.equal(reads, 2);
  assert.equal(once.asked.length, 1);
  // Et helt gem afvises; svarer databasen igen, går næste gem igennem. Fejlen huskes ikke.
  let down = true;
  const back = client({ data: false, error: null }, { flag: () => (down ? TIMEOUT : { data: { value: "2026-12-22" }, error: null }) });
  const guard = createMidnightSaveGuard({ supabase: back, now: () => NOW });
  assert.equal((await run(guard, { team: { id: "t1" } })).code, 409);
  down = false;
  assert.equal((await run(guard, { team: { id: "t1" } })).nexted, true);
});

test("#9588 vagten: tændt og læst i dag, så fejler læsningen: databasen spørges stadig", async () => {
  let down = false;
  const answer = { data: true, error: null };
  const supabase = client(answer, { flag: () => (down ? TIMEOUT : { data: { value: "2026-12-22" }, error: null }) });
  const captured = [];
  const guard = createMidnightSaveGuard({ supabase, now: () => NOW, captureExceptionFn: (e) => captured.push(e.message) });
  assert.equal((await run(guard, { team: { id: "t1" } })).code, 409);
  down = true; answer.data = false; // gårsdagen er lukket imens
  assert.equal((await run(guard, { team: { id: "t1" } })).nexted, true, "holdets gårsdag er lukket, så gemmet går igennem");
  assert.equal(supabase.asked.length, 2);
  assert.equal(captured.length, 1, "læsefejlen meldes, selv om gemmet går igennem");
});

test("#9588 vagten: slukket læst i går siger intet om i dag; slukket læst i dag gør", async () => {
  let clock = new Date("2026-12-22T11:00:00Z"); // 22/12 kl. 12. Vagten kender kun dette ur.
  let down = false;
  const supabase = client({ data: true, error: null }, { flag: () => (down ? TIMEOUT : { data: { value: "off" }, error: null }) });
  const captured = [];
  const guard = createMidnightSaveGuard({ supabase, now: () => clock, captureExceptionFn: (e) => captured.push(e.message) }), team = { team: { id: "t1" } };
  assert.equal((await run(guard, team)).nexted, true);
  down = true;
  // Samme dag, længe efter at minuttet er gået: slukket, så en læsefejl blokerer ikke gem.
  clock = new Date("2026-12-22T15:00:00Z");
  assert.equal((await run(guard, team)).nexted, true, "samme danske dato");
  assert.equal(captured.length, 1, "meldes, selv om gemmet går igennem");
  // Kontakten kan være tændt om aftenen. Efter midnat venter gemmet, til den kan læses.
  clock = NOW;
  const out = await run(guard, team);
  assert.deepEqual([out.nexted, out.code, out.body], WAIT);
  assert.equal(supabase.asked.length, 0);
});

// Codex 22/12: cachen følger vagtens ur, ikke maskinens, og samtidige gem deler ét opslag.
test("#9588 vagten: slukket læst kl. 12 genbruges ikke efter midnat, når kontakten er tændt imens", async () => {
  let clock = new Date("2026-12-22T11:00:00Z"), value = "off";
  const supabase = client({ data: true, error: null }, { flag: () => ({ data: { value }, error: null }) });
  const guard = createMidnightSaveGuard({ supabase, now: () => clock }), team = { team: { id: "t1" } };
  assert.equal((await run(guard, team)).nexted, true);
  clock = new Date("2026-12-22T11:00:59Z");
  assert.equal((await run(guard, team)).nexted, true);
  assert.equal(supabase.reads.length, 1, "samme minut: ét opslag");
  value = "2026-12-22"; clock = NOW;
  assert.equal((await run(guard, team)).code, 409);
});

test("#9588 vagten: samtidige gem deler ét opslag, også når det fejler, og fejlen huskes ikke", async () => {
  let down = false;
  const supabase = client({ data: false, error: null }, { flag: () => (down ? TIMEOUT : { data: { value: "off" }, error: null }) });
  const guard = createMidnightSaveGuard({ supabase, now: () => NOW });
  const five = () => Promise.all(Array.from({ length: 5 }, () => run(guard, { team: { id: "t1" } })));
  assert.ok((await five()).every((out) => out.nexted));
  assert.equal(supabase.reads.length, 1);
  const cold = client({ data: false, error: null }, { flag: () => (down ? TIMEOUT : { data: { value: "off" }, error: null }) });
  const coldGuard = createMidnightSaveGuard({ supabase: cold, now: () => NOW });
  down = true;
  const waits = await Promise.all(Array.from({ length: 5 }, () => run(coldGuard, { team: { id: "t1" } })));
  assert.ok(waits.every((out) => out.code === 409));
  assert.equal(cold.reads.length, 2, "ét opslag og ét genforsøg for alle fem");
  down = false;
  assert.equal((await run(coldGuard, { team: { id: "t1" } })).nexted, true);
});

// Genkontrol 18/12 (P1): slukket via en manglende række må ikke blokere gem, heller ikke
// når app_config bagefter ikke svarer.
test("#9435 vagten: manglende række, og app_config svarer ikke: gem passerer uden RPC", async () => {
  let reads = 0;
  const supabase = client({ data: null, error: { code: "57014", message: "timeout" } },
    { flag: () => (++reads === 1 ? { data: null, error: null } : { data: null, error: { message: "timeout" } }) });
  const guard = createMidnightSaveGuard({ supabase, now: () => NOW });
  for (let i = 0; i < 3; i++) assert.deepEqual(Object.values(await run(guard, { team: { id: "t1" } })).slice(0, 2), [true, null], `gem ${i}`);
  assert.equal(reads, 1, "den manglende række caches; ingen ny læsning ved hvert gem");
  assert.equal(supabase.asked.length, 0);
});

test("#9435 vagten: en læsefejl lader intet gem slippe igennem (503) og meldes", async () => {
  const captured = [];
  const out = await run(createMidnightSaveGuard({ supabase: client({ data: null, error: { code: "57014", message: "timeout" } }), now: () => NOW, captureExceptionFn: (e) => captured.push(e.message) }), { team: { id: "t1" } });
  assert.deepEqual([out.nexted, out.code, out.body], [false, 503, { error: "training_state_unavailable" }]);
  assert.match(captured[0], /previous date settling: timeout/);
});
