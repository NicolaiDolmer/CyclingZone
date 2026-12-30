import test from "node:test";
import assert from "node:assert/strict";
import { waitingRaceIds } from "../components/race/centre/raceCentreModel.ts";
import { joinSlots, NO_ROWS, nonStarters, parseSelection, ridingDivisions, toSlot, type RaceRow } from "./raceCentreRows.ts";

const race = (over: Partial<RaceRow> = {}): RaceRow => ({ id: "r", name: "Løb", stages: 3, stages_completed: 1, status: "scheduled", race_type: "stage_race", league_division_id: 2, squad: null, ...over });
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
  assert.deepEqual(toSlot(row, race(), own).outEarlier, [{ riderId: "a", stage: 1 }], "udgået på en tidligere etape; syg før start er ikke en hemmelighed");
});

test("skadet ved start på 1. etape: ikke med; styrtet undervejs: står der endnu", () => {
  const entry = (rider_id: string, injured_until: string | null, race_id = "r") => ({ race_id, rider_id, rider: { rider_condition: { injured_until } } });
  const crash = { race_id: "r", rider_id: "styrtet", stage_number: 1, kind: "crash", outcome: "abandon" };
  const entries = [entry("rask", null), entry("skadet", "2026-08-17"), entry("klar igen", "2026-08-16"), entry("styrtet", "2026-08-25"), entry("skadet", "2026-08-25", "senere"), { race_id: "r", rider_id: "uden tal" }];
  const out = nonStarters(entries, [crash], [], new Set(["r"]), "2026-08-17");
  assert.deepEqual(out.filter((a) => a.kind === "injury"), [{ race_id: "r", rider_id: "skadet", stage_number: 1, kind: "injury" }]);
  assert.deepEqual(toSlot({ ...row, stage_number: 1 }, race(), { riders: entries, abandons: out, withdrawals: [] }).riderIds, ["rask", "klar igen", "styrtet", "uden tal"]);
});

test("startede på 1. etape i dag og blev skadet i træningen bagefter: står der endnu", () => {
  const entries = ["startede", "skadet før"].map((rider_id) => ({ race_id: "r", rider_id, rider: { rider_condition: { injured_until: "2026-08-25" } } }));
  const out = nonStarters(entries, [], [{ race_id: "r", rider_id: "startede" }], new Set(["r"]), "2026-08-17");
  assert.deepEqual(toSlot({ ...row, stage_number: 1 }, race(), { riders: entries, abandons: out, withdrawals: [] }).riderIds, ["startede"]);
});

test("to etaper samme dag: uden spor af start står rytteren på 1. etape, men ikke på 2.", () => {
  const entries = ["startede", "intet spor"].map((rider_id) => ({ race_id: "r", rider_id }));
  const own = { riders: entries, withdrawals: [], abandons: nonStarters(entries, [], [{ race_id: "r", rider_id: "startede" }], new Set(["r"]), "2026-08-17") };
  assert.deepEqual(toSlot({ ...row, stage_number: 1 }, race(), own).riderIds, ["startede", "intet spor"], "en udgået, hvis hændelse ikke er skrevet endnu, røbes ikke");
  assert.deepEqual(toSlot(row, race(), own).riderIds, ["startede"]);
  // Før 1. etape er skrevet, ved vi intet om, hvem der startede.
  assert.deepEqual(nonStarters(entries, [], [], new Set(["r"]), "2026-08-17"), []);
});

test("senere etaper: den, der aldrig startede, er stadig ude, også når skaden er overstået", () => {
  const entries = ["a", "b", "c"].map((rider_id) => ({ race_id: "r", rider_id }));
  const finished = [{ race_id: "r", rider_id: "a" }];
  const crash = { race_id: "r", rider_id: "b", stage_number: 1, kind: "crash", outcome: "abandon" };
  const out = (incidents: Parameters<typeof nonStarters>[1], results: Parameters<typeof nonStarters>[2]) => nonStarters(entries, incidents, results, new Set(), "2026-08-17").map((a) => a.rider_id);
  assert.deepEqual(out([crash], finished), ["c"]);
  assert.deepEqual(out([crash, { ...crash, rider_id: "a" }], []), ["c"], "alle andre udgik på 1. etape: etapen er kørt");
  assert.deepEqual(out([], []), [], "uden spor fra 1. etape gættes der ikke");
  assert.deepEqual(out([{ ...crash, stage_number: 2 }], []), [], "en senere udgåelse siger intet om 1. etapes resultater");
});

test("en etape uden sit løb udelades i stedet for at stå uden navn", () => {
  assert.equal(joinSlots([row, { ...row, race_id: "ukendt" }], [race()], NO_ROWS).length, 1);
});

test("#10002: et løb i en lukket gruppe vises ikke og ventes ikke på, men kommer frem, når gruppen åbnes", () => {
  const unraced = (retired_at: string | null) => joinSlots([{ ...row, stage_number: 1 }], [race({ stages_completed: 0, division: { retired_at } })], NO_ROWS);
  const after = Date.parse(row.scheduled_at) + 3_600_000;
  assert.deepEqual(waitingRaceIds(unraced("2026-08-10T10:00:00Z"), after), []);
  assert.equal(unraced("2026-08-10T10:00:00Z").length, 0);
  assert.equal(unraced(null).length, 1);
  assert.deepEqual(waitingRaceIds(unraced(null), after), ["r"]);
});

test("udtagelsen: antal og mål, og null når den ikke kan aflæses", () => {
  assert.deepEqual(parseSelection({ enabled: true, size: { min: 3, max: 4 }, selection: { rider_ids: ["a", "b", "c", "d"] } }), { selected: 4, max: 4, complete: true, absence: null, locked: false });
  assert.equal(parseSelection({ enabled: true, lineup_locked: true, size: { max: 7 }, selection: null })?.locked, true);
  assert.equal(parseSelection({ enabled: true, size: { min: 3, max: 4 }, selection: null })?.complete, false);
  assert.equal(parseSelection({ enabled: false, size: { max: 4 } }), null);
  assert.equal(parseSelection({}), null);
});
