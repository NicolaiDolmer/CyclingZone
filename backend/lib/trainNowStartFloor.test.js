// #8933: the read-only start-floor check behind the Train now warning.
import test from "node:test";
import assert from "node:assert/strict";
import { splitShortRacesByStartFloor, loadTrainNowStartFloor } from "./trainNowStartFloor.js";

const SHORT = [{ id: "sen" }, { id: "u23" }, { id: "jun" }];
const SQUADS = new Map([["sen", "senior"], ["u23", "u23"], ["jun", "junior"]]);

test("pure split: a youth squad below the floor is never warned about; senior always stays", () => {
  assert.deepEqual(
    splitShortRacesByStartFloor({ shortRaces: SHORT, squadByRace: SQUADS, counts: { u23: 5, junior: 6 } }),
    { shortRaces: [{ id: "sen" }, { id: "jun" }], cannotStartRaceIds: ["u23"] },
  );
  assert.deepEqual(
    splitShortRacesByStartFloor({ shortRaces: SHORT, squadByRace: SQUADS, counts: { u23: 0, junior: 0 } }).cannotStartRaceIds,
    ["u23", "jun"],
  );
});

test("pure split: no counts means no change (fail toward the warning)", () => {
  assert.deepEqual(
    splitShortRacesByStartFloor({ shortRaces: SHORT, squadByRace: SQUADS, counts: null }),
    { shortRaces: SHORT, cannotStartRaceIds: [] },
  );
});

function fakeRaces(rows, { error = null } = {}) {
  const reads = [];
  return {
    reads,
    from(table) {
      reads.push(table);
      return { select() { return this; }, in: async () => ({ data: error ? null : rows, error }) };
    },
  };
}

test("loader: reads nothing without short races; only one race read when no youth race is short", async () => {
  const none = fakeRaces([]);
  assert.deepEqual(await loadTrainNowStartFloor({ supabase: none, team: { id: "t" }, shortRaces: [], tickDate: "2026-10-01" }),
    { shortRaces: [], cannotStartRaceIds: [] });
  assert.deepEqual(none.reads, []);
  const senior = fakeRaces([{ id: "sen", squad: "senior" }]);
  let counted = 0;
  const out = await loadTrainNowStartFloor({
    supabase: senior, team: { id: "t" }, shortRaces: [{ id: "sen" }], tickDate: "2026-10-01",
    loadCounts: async () => { counted += 1; return new Map(); }, raceSeasonNumber: async () => 6,
  });
  assert.deepEqual(out, { shortRaces: [{ id: "sen" }], cannotStartRaceIds: [] });
  assert.equal(counted, 0, "no roster read for a senior race");
});

test("loader: uses the shared count for the team and the page's date", async () => {
  const seen = [];
  const out = await loadTrainNowStartFloor({
    supabase: fakeRaces([{ id: "u23", squad: "u23" }, { id: "jun", squad: "junior" }]),
    team: { id: "t" }, shortRaces: [{ id: "u23" }, { id: "jun" }], tickDate: "2026-10-01",
    loadCounts: async (args) => { seen.push(args); return new Map([["t", { u23: 2, junior: 7 }]]); }, raceSeasonNumber: async () => 6,
  });
  assert.deepEqual(out, { shortRaces: [{ id: "jun" }], cannotStartRaceIds: ["u23"] });
  assert.deepEqual(seen.map(({ teamIds, todayStr, seasonNumber }) => ({ teamIds, todayStr, seasonNumber })), [{ teamIds: ["t"], todayStr: "2026-10-01", seasonNumber: 6 }]);
});

test("loader: a team with no eligible youth riders at all is below the floor", async () => {
  const out = await loadTrainNowStartFloor({
    supabase: fakeRaces([{ id: "u23", squad: "u23" }]), team: { id: "t" }, shortRaces: [{ id: "u23" }], tickDate: "2026-10-01",
    loadCounts: async () => new Map(), raceSeasonNumber: async () => 6,
  });
  assert.deepEqual(out.cannotStartRaceIds, ["u23"]);
});

test("loader: a failed read keeps every warning (never hides one by error)", async () => {
  const short = [{ id: "u23" }];
  assert.deepEqual(await loadTrainNowStartFloor({
    supabase: fakeRaces([], { error: { message: "boom" } }), team: { id: "t" }, shortRaces: short, tickDate: "2026-10-01",
  }), { shortRaces: short, cannotStartRaceIds: [] });
  assert.deepEqual(await loadTrainNowStartFloor({
    supabase: fakeRaces([{ id: "u23", squad: "u23" }]), team: { id: "t" }, shortRaces: short, tickDate: "2026-10-01",
    loadCounts: async () => { throw new Error("boom"); }, raceSeasonNumber: async () => 6,
  }), { shortRaces: short, cannotStartRaceIds: [] });
});

test("Rule B (#6740): a race the team starts short after injuries keeps its warning", () => {
  const short = [{ id: "jun", startsShort: true }];
  assert.deepEqual(
    splitShortRacesByStartFloor({ shortRaces: short, squadByRace: SQUADS, counts: { u23: 6, junior: 5 } }),
    { shortRaces: short, cannotStartRaceIds: [] },
  );
});

test("review #8936: each race is counted in its own season (season change-over), unknown season keeps the warning", async () => {
  const seen = [];
  const out = await loadTrainNowStartFloor({
    supabase: fakeRaces([{ id: "old", squad: "junior", season_id: "s5" }, { id: "new", squad: "junior", season_id: "s6" }, { id: "lost", squad: "junior", season_id: "x" }]),
    team: { id: "t" }, shortRaces: [{ id: "old" }, { id: "new" }, { id: "lost" }], tickDate: "2026-10-01",
    raceSeasonNumber: async ({ race }) => ({ s5: 5, s6: 6 })[race.season_id] ?? null,
    loadCounts: async ({ seasonNumber }) => { seen.push(seasonNumber); return new Map([["t", { u23: 0, junior: seasonNumber === 5 ? 6 : 5 }]]); },
  });
  assert.deepEqual(seen.sort(), [5, 6]);
  assert.deepEqual(out.cannotStartRaceIds, ["new"], "S5 still has 6 juniors; S6 has 5");
  assert.deepEqual(out.shortRaces.map((r) => r.id), ["old", "lost"]);
});
