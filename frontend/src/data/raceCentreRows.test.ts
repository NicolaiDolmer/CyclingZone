import test from "node:test";
import assert from "node:assert/strict";
import { joinSlots, NO_ROWS, parseSelection, ridingDivisions, toSlot, type RaceRow } from "./raceCentreRows.ts";

const race = (over: Partial<RaceRow> = {}): RaceRow => ({ id: "r", name: "Løb", stages: 3, stages_completed: 1, status: "scheduled", league_division_id: 2, squad: null, ...over });
const row = { race_id: "r", stage_number: 2, scheduled_at: "2026-08-17T14:15:00Z" };

test("en trup, der kun træner, giver ingen løb i holdets dag", () => {
  const team = { id: "t", league_division_id: 2, u23_league_division_id: 21, junior_league_division_id: 31 };
  assert.deepEqual(ridingDivisions(team, []), [2, 21, 31]);
  assert.deepEqual(ridingDivisions(team, ["u23"]), [2, 31]);
  assert.deepEqual(ridingDivisions(null, []), []);
});

test("afmelding, udeblevet start og aflysning læses hver for sig", () => {
  const own = (withdrawn_reason: string | null) => ({ riders: [{ race_id: "r", rider_id: "a" }, { race_id: "x", rider_id: "b" }], abandons: [], withdrawals: [{ race_id: "r", withdrawn_reason }] });
  assert.equal(toSlot(row, race(), own(null)).absence, "withdrawn");
  assert.equal(toSlot(row, race(), own("did_not_start")).absence, "didNotStart");
  assert.deepEqual(toSlot(row, race(), own(null)).riderIds, ["a"]);
  assert.equal(toSlot(row, race({ status: "completed" }), NO_ROWS).cancelled, true);
  assert.equal(toSlot(row, race({ status: "completed", stages_completed: 3 }), NO_ROWS).cancelled, false);
});

test("ude før etapen: væk fra holdet; udgået under etapen: står der endnu, så intet røbes", () => {
  const out = (rider_id: string, stage_number: number, kind: string, race_id = "r") => ({ race_id, rider_id, stage_number, kind });
  const own = {
    riders: ["a", "b", "c", "d", "e"].map((rider_id) => ({ race_id: "r", rider_id })), withdrawals: [],
    abandons: [out("a", 1, "crash"), out("b", 2, "illness"), out("c", 2, "crash"), out("d", 3, "crash"), out("e", 1, "crash", "x")],
  };
  assert.deepEqual(toSlot(row, race(), own).riderIds, ["c", "d", "e"]);
});

test("en etape uden sit løb udelades i stedet for at stå uden navn", () => {
  assert.equal(joinSlots([row, { ...row, race_id: "ukendt" }], [race()], NO_ROWS).length, 1);
});

test("udtagelsen: antal og mål, og null når den ikke kan aflæses", () => {
  assert.deepEqual(parseSelection({ enabled: true, size: { min: 3, max: 4 }, selection: { rider_ids: ["a", "b", "c", "d"] } }), { selected: 4, max: 4, complete: true, absence: null });
  assert.equal(parseSelection({ enabled: true, size: { min: 3, max: 4 }, selection: null })?.complete, false);
  assert.equal(parseSelection({ enabled: false, size: { max: 4 } }), null);
  assert.equal(parseSelection({}), null);
});
