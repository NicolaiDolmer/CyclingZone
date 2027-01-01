import test from "node:test";
import assert from "node:assert/strict";
import {
  TEAM_SETUP_WINDOW_MS,
  SPONSOR_GRACE_MS,
  isTeamStillBeingSetUp,
  isTeamSetupComplete,
  deriveTeamSetupSteps,
  readTeamSetupProgress,
  hasTeamReadyMarker,
  writeTeamReadyMarker,
  isNewAccount,
  NEW_ACCOUNT_WINDOW_MS,
} from "./teamSetupProgress.ts";

const NOW = Date.parse("2026-11-30T15:11:20Z");
const createdAgo = (ms: number) => new Date(NOW - ms).toISOString();

test("fresh team without squad is still being set up (reload mid-creation)", () => {
  const progress = { team: { id: "t", created_at: createdAgo(5_000), starter_squad_allocated_at: null }, riderCount: 0, hasSponsor: false };
  assert.equal(isTeamStillBeingSetUp(progress, NOW), true);
});

test("old team is never held back, even without sponsor or squad", () => {
  const progress = { team: { id: "t", created_at: createdAgo(TEAM_SETUP_WINDOW_MS + 1), starter_squad_allocated_at: null }, riderCount: 0, hasSponsor: false };
  assert.equal(isTeamStillBeingSetUp(progress, NOW), false);
});

test("unknown created_at fails open", () => {
  assert.equal(isTeamStillBeingSetUp({ team: { id: "t", created_at: null }, riderCount: 0, hasSponsor: false }, NOW), false);
});

test("no team is not 'being set up' (that is the bootstrap path)", () => {
  assert.equal(isTeamStillBeingSetUp({ team: null, riderCount: 0, hasSponsor: false }, NOW), false);
});

test("complete once squad and sponsor exist", () => {
  const progress = { team: { id: "t", created_at: createdAgo(9_000), starter_squad_allocated_at: createdAgo(4_000) }, riderCount: 12, hasSponsor: true };
  assert.equal(isTeamSetupComplete(progress, NOW), true);
  assert.equal(isTeamStillBeingSetUp(progress, NOW), false);
});

test("between seasons: squad without sponsor completes after the grace period", () => {
  const base = { riderCount: 12, hasSponsor: false };
  const early = { ...base, team: { id: "t", created_at: createdAgo(SPONSOR_GRACE_MS - 1_000), starter_squad_allocated_at: createdAgo(1_000) } };
  const late = { ...base, team: { id: "t", created_at: createdAgo(SPONSOR_GRACE_MS + 1_000), starter_squad_allocated_at: createdAgo(1_000) } };
  assert.equal(isTeamSetupComplete(early, NOW), false);
  assert.equal(isTeamSetupComplete(late, NOW), true);
});

test("steps tick in server order and carry the real rider count", () => {
  assert.deepEqual(deriveTeamSetupSteps(null).map((s) => s.done), [false, false, false]);
  const teamOnly = { team: { id: "t", starter_squad_allocated_at: null }, riderCount: 0, hasSponsor: false };
  assert.deepEqual(deriveTeamSetupSteps(teamOnly).map((s) => s.done), [true, false, false]);
  const withRiders = { team: { id: "t", starter_squad_allocated_at: "x" }, riderCount: 12, hasSponsor: false };
  const steps = deriveTeamSetupSteps(withRiders);
  assert.deepEqual(steps.map((s) => s.done), [true, true, false]);
  assert.equal(steps[1].count, 12);
  // Sponsor kan aldrig hakkes af før truppen, selv hvis rækkefølgen i data afviger.
  const sponsorFirst = { team: { id: "t", starter_squad_allocated_at: null }, riderCount: 0, hasSponsor: true };
  assert.deepEqual(deriveTeamSetupSteps(sponsorFirst).map((s) => s.done), [true, false, false]);
});

test("finished without sponsor hides the sponsor step instead of leaving it pending", () => {
  const progress = { team: { id: "t", starter_squad_allocated_at: "x" }, riderCount: 12, hasSponsor: false };
  assert.deepEqual(deriveTeamSetupSteps(progress, { finished: true }).map((s) => s.key), ["team", "riders"]);
  assert.deepEqual(deriveTeamSetupSteps(progress, { finished: false }).map((s) => s.key), ["team", "riders", "sponsor"]);
});

function fakeSupabase({ team, riderCount = 0, sponsorCount = 0, riderError = null, teamError = null }: { team: any; teamError?: unknown; riderCount?: number; sponsorCount?: number; riderError?: unknown }) {
  return {
    from(table: string) {
      const q: any = {
        select() { return q; },
        eq() {
          if (table === "riders") return Promise.resolve({ count: riderCount, error: riderError });
          if (table === "sponsor_contracts") return Promise.resolve({ count: sponsorCount, error: null });
          return q;
        },
        maybeSingle() { return Promise.resolve({ data: team, error: teamError }); },
      };
      return q;
    },
  };
}

test("readTeamSetupProgress reads team, riders and sponsor", async () => {
  const team = { id: "t", name: "Testhold", created_at: createdAgo(3_000), starter_squad_allocated_at: null };
  const progress = await readTeamSetupProgress(fakeSupabase({ team, riderCount: 12, sponsorCount: 1 }), "u");
  assert.deepEqual(progress, { team, riderCount: 12, hasSponsor: true });
});

test("readTeamSetupProgress treats a failed sub-read as not done", async () => {
  const team = { id: "t", created_at: createdAgo(3_000), starter_squad_allocated_at: "x" };
  const progress = await readTeamSetupProgress(fakeSupabase({ team, riderCount: 12, riderError: { message: "boom" } }), "u");
  assert.equal(progress.riderCount, 0);
});

test("readTeamSetupProgress without team", async () => {
  assert.deepEqual(await readTeamSetupProgress(fakeSupabase({ team: null }), "u"), { team: null, riderCount: 0, hasSponsor: false });
});

test("readTeamSetupProgress: a failed team read is not \"no team\"", async () => {
  await assert.rejects(readTeamSetupProgress(fakeSupabase({ team: null, teamError: new Error("refused") }), "u"), /refused/);
});

test("ready marker is per user and survives blocked storage", () => {
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
  assert.equal(hasTeamReadyMarker(storage, "u1"), false);
  writeTeamReadyMarker(storage, "u1");
  assert.equal(hasTeamReadyMarker(storage, "u1"), true);
  assert.equal(hasTeamReadyMarker(storage, "u2"), false);
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(hasTeamReadyMarker(blocked, "u1"), false);
  assert.doesNotThrow(() => writeTeamReadyMarker(blocked, "u1"));
  assert.equal(hasTeamReadyMarker(storage, null), false);
});

test("only accounts younger than a day can meet the ready screen", () => {
  assert.equal(isNewAccount(createdAgo(60_000), NOW), true);
  assert.equal(isNewAccount(createdAgo(NEW_ACCOUNT_WINDOW_MS + 1), NOW), false);
  assert.equal(isNewAccount(null, NOW), false);
  assert.equal(isNewAccount("not a date", NOW), false);
});
