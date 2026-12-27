import test from "node:test";
import assert from "node:assert/strict";
import { settleFinalDateRaceSessions } from "./settleFinalDateRaceSessions9935.mjs";

const supabase = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "S", number: 6 }, error: null }) }) }) }) };
const base = {
  supabase, now: new Date("2026-12-26T15:40:00Z"), logger: { log() {}, error() {} },
  loadFinalDate: async () => "2026-12-26", loadBlockers: async () => ({ blocked: false }), loadCutover: async () => ({ locked: false }),
};
const ran = { ran: true, planned: 1, settled: 1, alreadyRan: 0, failed: 0, failures: [] };

test("proevekoerslen taeller og skriver ikke", async () => {
  const out = await settleFinalDateRaceSessions({ ...base, settle: async (a) => {
    await a.runDay({ teamId: "T", eligibleRiderIds: ["a", "b"] });
    return ran;
  } });
  assert.equal(out.plannedTeams, 1);
  assert.equal(out.plannedRiderSessions, 2);
});

test("skrivning bruger motorens egen runDay", async () => {
  await settleFinalDateRaceSessions({ ...base, execute: true, settle: async (a) => {
    assert.equal("runDay" in a, false);
    return ran;
  } });
});

test("skriver aldrig paa forkert dag, med aabne loeb eller under skiftet", async () => {
  const never = async () => { throw new Error("must not settle"); };
  for (const [change, text] of [
    [{ loadFinalDate: async () => "2026-12-27" }, /sidste dato/],
    [{ loadBlockers: async () => ({ blocked: true, detail: "3 loeb mangler" }) }, /3 loeb mangler/],
    [{ loadCutover: async () => ({ locked: true }) }, /i gang/],
  ]) await assert.rejects(settleFinalDateRaceSessions({ ...base, ...change, execute: true, settle: never }), text);
});

test("sprunget over eller fejlet er aldrig groent", async () => {
  await assert.rejects(settleFinalDateRaceSessions({ ...base, execute: true, settle: async () => ({ ran: false, skipped: "after_season_end" }) }), /after_season_end/);
  await assert.rejects(settleFinalDateRaceSessions({ ...base, execute: true, settle: async () => ({ ...ran, failed: 1 }) }), /fejlede/);
});
