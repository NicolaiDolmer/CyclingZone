import { test } from "node:test";
import assert from "node:assert/strict";
import { buildScoutReportRows } from "./scoutReportRows.ts";

test("én række pr. rytter; seneste rapport vinder kilde og dato, topfund bevares (#9119)", () => {
  const rows = buildScoutReportRows({
    completed: [
      { kind: "mission", completed_at: "2026-12-01T10:00:00Z", mission_criteria: { scope: "u23" }, result: { shortlist: ["a", "b"], top_rider_id: "a" } },
    ],
    teamHistory: [{ rider_id: "a", completed_at: "2026-12-05T10:00:00Z" }],
  });
  const a = rows.find((r) => r.riderId === "a");
  assert.equal(rows.length, 2);
  assert.equal(a?.source, "single");
  assert.equal(a?.date, "2026-12-05T10:00:00Z");
  assert.equal(a?.isTop, true);
  assert.equal(rows.find((r) => r.riderId === "b")?.source, "mission");
});

test("skjulte ryttere (rider_id null) og tomme kilder giver ingen række (#9119)", () => {
  assert.deepEqual(buildScoutReportRows({ completed: null, teamHistory: [{ rider_id: null, completed_at: null }] }), []);
  assert.deepEqual(buildScoutReportRows({ completed: [{ kind: "target" }], teamHistory: [] }), []);
});
