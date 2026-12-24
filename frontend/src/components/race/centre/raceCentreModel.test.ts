import test from "node:test";
import assert from "node:assert/strict";
import { buildCentreDay, liveGroups, parseDivisionIds, squadOf, waitingRaceIds, withDivision, type CentreSlot } from "./raceCentreModel.ts";
import type { ReplayGroup } from "../stagePageV2/raceStoryModel.ts";

const NOW = Date.parse("2026-08-17T14:30:00Z"); // 16.30 i København
const at = (time: string) => Date.parse(`2026-08-17T${time}:00Z`);
const slot = (raceId: string, time: string, over: Partial<CentreSlot> = {}): CentreSlot => ({
  raceId, raceName: raceId, stageNumber: 1, totalStages: 1, stagesCompleted: 0, scheduledMs: at(time),
  squad: "senior", divisionId: 2, cancelled: false, riderIds: [], absence: null, ...over,
});
const build = (slots: CentreSlot[], followed: number[] = []) =>
  buildCentreDay(slots, { nowMs: NOW, ownDivisionIds: new Set([2, 21, 31]), followedIds: new Set(followed) });
const ids = (races: Array<{ raceId: string }>) => races.map((r) => r.raceId);

test("live: holdets kørende løb står øverst, resten af dagen live, kommende, kørt og uden gentagelse", () => {
  const day = build([
    slot("aften", "17:00"),
    slot("junior", "14:10", { squad: "junior", divisionId: 31, riderIds: ["j"], stagesCompleted: 1 }),
    slot("senior", "14:15", { riderIds: ["a"], stagesCompleted: 1 }),
    slot("morgen", "10:00", { riderIds: ["a"], stagesCompleted: 1 }),
  ]);
  assert.equal(day.lead?.kind, "live");
  assert.equal(day.lead?.race.raceId, "senior", "senior før junior, når begge er live");
  assert.deepEqual(ids(day.rest), ["junior", "aften", "morgen"]);
  assert.deepEqual(day.rest.map((r) => r.state), ["live", "upcoming", "finished"]);
});

test("et live-løb i holdets division uden egne ryttere kommer ikke øverst", () => {
  const day = build([slot("uden", "14:15", { stagesCompleted: 1 }), slot("naeste", "17:00")]);
  assert.equal(day.lead?.kind, "next");
  assert.equal(day.lead?.race.raceId, "naeste");
  assert.equal(day.rest[0].riding, false);
});

test("afmeldt hold: rytterne står der stadig, men løbet er hverken live-top eller næste løb", () => {
  const day = build([
    slot("afmeldt-live", "14:15", { riderIds: ["a"], absence: "withdrawn" }),
    slot("afmeldt-senere", "16:00", { riderIds: ["a"], absence: "withdrawn" }),
    slot("koerer", "17:00", { riderIds: ["a"] }),
  ]);
  assert.equal(day.lead?.race.raceId, "koerer");
  assert.deepEqual(ids(day.rest), ["afmeldt-live", "afmeldt-senere"]);
});

test("intet live og ingen flere løb i dag: intet øverst, men dagens kørte løb står der", () => {
  const day = build([slot("koert", "10:00", { riderIds: ["a"], stagesCompleted: 1 })]);
  assert.equal(day.lead, null);
  assert.equal(day.ownToday, true);
  assert.deepEqual(ids(day.rest), ["koert"]);
});

test("ingen løb i dag: andres løb vises kun, når divisionen er valgt", () => {
  const other = [slot("andre", "17:00", { divisionId: 7 }), slot("u23", "18:00", { divisionId: 25, squad: "u23" })];
  const none = build(other);
  assert.deepEqual([none.lead, none.rest, none.followed, none.ownToday], [null, [], [], false]);
  assert.deepEqual(ids(none.others), ["andre", "u23"], "de øvrige løb kan stadig nås");
  const day = build(other, [25]);
  assert.deepEqual([ids(day.followed), ids(day.others)], [["u23"], ["andre"]]);
});

test("et løb i en valgt division, holdet selv kører i, gentages ikke", () => {
  const day = build([slot("eget", "17:00", { divisionId: 7, riderIds: ["a"] })], [7]);
  assert.equal(day.lead?.race.raceId, "eget");
  assert.deepEqual(day.followed, []);
});

test("et aflyst løb er aldrig live", () => {
  const day = build([slot("aflyst", "14:15", { riderIds: ["a"], cancelled: true })]);
  assert.equal(day.lead, null);
  assert.equal(day.rest[0].state, "cancelled");
});

test("kun etaper, der er startet uden at være skrevet, spørges der igen til", () => {
  assert.deepEqual(waitingRaceIds([
    slot("venter", "14:29"), slot("skrevet", "14:15", { stagesCompleted: 1 }), slot("senere", "17:00"), slot("aflyst", "12:00", { cancelled: true }),
  ], NOW), ["venter"]);
});

test("valgte divisioner: ét flueben ændrer kun sin egen division", () => {
  assert.equal(withDivision("7,25", 9, true), "7,9,25");
  assert.equal(withDivision("7,9,25", 9, false), "7,25");
  assert.equal(withDivision(undefined, 9, true), "9");
  assert.equal(withDivision("9", 9, false), "");
  assert.deepEqual(parseDivisionIds("7, 7,x,,25"), [7, 25]);
  assert.equal(squadOf(null), "senior");
});

const group = (over: Partial<ReplayGroup>): ReplayGroup => ({ groupId: "g", km: 100, gapS: 0, size: 5, front: false, peloton: false, mine: [], riderIds: [], ...over });
const isBreakaway = (g: ReplayGroup) => g.groupId.startsWith("breakaway");

test("udbrud og felt: mærker, afstand og hvor de egne ryttere er", () => {
  const live = liveGroups([
    group({ groupId: "breakaway-1", front: true, mine: ["a"] }),
    group({ groupId: "peloton", km: 98.6, gapS: 112, peloton: true, mine: ["b", "c", "ude"] }),
    group({ groupId: "grupetto", km: 95, gapS: 400, mine: ["d"] }),
  ], { isBreakaway, outIds: new Set(["ude"]) });
  assert.deepEqual(live.marks, [{ name: "breakaway", km: 100 }, { name: "peloton", km: 98.6 }]);
  assert.equal(live.gap?.seconds, 112);
  assert.ok(Math.abs((live.gap?.km ?? 0) - 1.4) < 1e-9);
  assert.deepEqual([live.ahead, live.inPeloton, live.behind], [["a"], ["b", "c"], ["d"]]);
});

test("ukendt sted giver intet mærke og ingen afstand i kilometer", () => {
  const live = liveGroups([group({ groupId: "breakaway-1", front: true }), group({ groupId: "peloton", km: null, gapS: 60, peloton: true })], { isBreakaway });
  assert.deepEqual(live.marks, [{ name: "breakaway", km: 100 }]);
  assert.deepEqual(live.gap, { name: "breakaway", seconds: 60, km: null });
});

test("feltet samlet forrest: ét mærke og ingen afstand", () => {
  const live = liveGroups([group({ groupId: "peloton", front: true, peloton: true, mine: ["a"] })], { isBreakaway });
  assert.deepEqual(live.marks, [{ name: "peloton", km: 100 }]);
  assert.equal(live.gap, null);
});

test("uden et kendt felt siges intet om, hvem der er foran eller bag", () => {
  const live = liveGroups([group({ front: true, mine: ["a"] }), group({ gapS: 9, mine: ["b"] })], { isBreakaway });
  assert.equal(live.pelotonKnown, false);
  assert.deepEqual([live.ahead, live.inPeloton, live.behind], [[], [], []]);
});
