// #9056: the completed-races list filters on the server and counts instead of listing ids.
import test from "node:test";
import assert from "node:assert/strict";
import {
  COMPLETED_RACES_SELECT,
  REPORTABLE_RACES_FILTER,
  poolRacesFilter,
  raceResultCount,
} from "./completedRacesQuery.ts";
import { racesForPool } from "./racesByPool.js";
import { raceHasReportableResults } from "./raceResultVisibility.js";

test("the select counts results and never lists their ids", () => {
  assert.ok(COMPLETED_RACES_SELECT.includes("results:race_results(count)"));
  assert.ok(!COMPLETED_RACES_SELECT.includes("race_results(id)"));
  assert.ok(COMPLETED_RACES_SELECT.startsWith("*,"));
});

test("poolRacesFilter: own pool plus shared races", () => {
  assert.equal(poolRacesFilter(4), "league_division_id.is.null,league_division_id.eq.4");
  assert.equal(poolRacesFilter("12"), "league_division_id.is.null,league_division_id.eq.12");
});

test("poolRacesFilter: no pool means no server filter (the list is never hidden)", () => {
  assert.equal(poolRacesFilter(null), null);
  assert.equal(poolRacesFilter(undefined), null);
});

test("poolRacesFilter: only a whole number reaches the filter", () => {
  for (const bad of ["4,id.neq.0", "4)", "", " 4", "-1", "1.5", {}, NaN]) {
    assert.equal(poolRacesFilter(bad), null, String(bad));
  }
});

test("raceResultCount reads the embedded count", () => {
  assert.equal(raceResultCount({ results: [{ count: 1602 }] }), 1602);
  assert.equal(raceResultCount({ results: { count: 7 } }), 7);
  assert.equal(raceResultCount({ results: [{ count: "12" }] }), 12);
});

test("raceResultCount is 0 when the count is missing", () => {
  for (const race of [null, undefined, {}, { results: null }, { results: [] }, { results: [{}] }, { results: [{ count: null }] }]) {
    assert.equal(raceResultCount(race), 0);
  }
});

// The server filters must keep exactly the rows the browser filters keep. A row the server
// drops can never come back, so the two rules are compared row by row.
const serverKeeps = (race: { status?: string | null; stages_completed?: number | null; league_division_id?: number | null }, poolId: number | null) => {
  const reportable = race.status === "completed" || (race.status === "scheduled" && (race.stages_completed ?? 0) > 0);
  const inPool = poolId == null || race.league_division_id == null || race.league_division_id === poolId;
  return reportable && inPool;
};

test("server filters keep the same races as racesForPool + raceHasReportableResults", () => {
  assert.equal(REPORTABLE_RACES_FILTER, "status.eq.completed,and(status.eq.scheduled,stages_completed.gt.0)");
  const races = [];
  for (const status of ["completed", "scheduled", "cancelled", null]) {
    for (const stages_completed of [null, 0, 1, 5, 21]) {
      for (const league_division_id of [null, 4, 7]) {
        races.push({ status, stages_completed, stages: 5, league_division_id });
      }
    }
  }
  for (const poolId of [null, 4]) {
    const browser = racesForPool(races, poolId).filter(raceHasReportableResults);
    const server = races.filter((race) => serverKeeps(race, poolId));
    assert.deepEqual(server, browser, `pool ${poolId}`);
  }
});
