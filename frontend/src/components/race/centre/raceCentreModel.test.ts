import test from "node:test";
import assert from "node:assert/strict";
import { buildCentreDay, liveGroups, parseDivisionIds, squadOf, stageResult, waitingRaceIds, withDivision, type CentreSlot, type ResultRow } from "./raceCentreModel.ts";
import type { ReplayGroup } from "../stagePageV2/raceStoryModel.ts";

const NOW = Date.parse("2026-08-17T14:30:00Z"); // 16.30 i København
const at = (time: string) => Date.parse(`2026-08-17T${time}:00Z`);
const slot = (raceId: string, time: string, over: Partial<CentreSlot> = {}): CentreSlot => ({
  raceId, raceName: raceId, raceType: "single", entered: false, stageNumber: 1, totalStages: 1, stagesCompleted: 0, scheduledMs: at(time),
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

test("resultat: etapens egne rækker, egen rytter markeret, og holdets bedste kun uden for top 3", () => {
  const row = (rank: number | null, team_id: string, over: Partial<ResultRow> = {}): ResultRow =>
    ({ race_id: "r", stage_number: 3, result_type: "stage", rank, rider_id: `${team_id}${rank}`, rider_name: `${team_id}${rank}`, team_id, ...over });
  const race = { raceId: "r", raceType: "stage_race", stageNumber: 3 };
  const others = [row(3, "x"), row(1, "x"), row(2, "x")];
  const noise = [row(1, "gc", { result_type: "gc" }), row(1, "anden", { stage_number: 2 }), row(null, "mig")];
  const outside = stageResult([...others, ...noise, row(40, "mig"), row(9, "mig")], race, "mig");
  assert.deepEqual(outside?.podium.map((r) => [r.rider_name, r.isOwn]), [["x1", false], ["x2", false], ["x3", false]]);
  assert.equal(outside?.ownBest?.rank, 9);
  const inside = stageResult([row(1, "x"), row(2, "mig"), row(9, "mig")], race, "mig");
  assert.deepEqual(inside?.podium.map((r) => r.isOwn), [false, true], "plads 9 er aldrig en del af top 3");
  assert.equal(inside?.ownBest, null);
  assert.equal(stageResult([row(1, "x", { race_id: "andet" })], race, "mig", "updating"), undefined, "svaret er på vej: aldrig 'intet resultat'");
  assert.equal(stageResult([row(1, "x", { race_id: "andet" })], race, "mig", "failed"), null, "svaret fejlede: heller ikke 'intet resultat'");
  assert.deepEqual(stageResult([row(9, "mig")], race, null), { podium: [], ownBest: null });
  // Et endagsløb gemmer kun "gc" på etape 1.
  assert.equal(stageResult([row(1, "x", { result_type: "gc", stage_number: 1 })], { raceId: "r", raceType: "single", stageNumber: 1 }, "mig")?.podium.length, 1);
});

test("resten af dagen: holdets egne løb først, også når et løb uden egne ryttere er live eller kørt senere", () => {
  const day = build([
    slot("lead", "14:15", { riderIds: ["a"], entered: true, stagesCompleted: 1 }),
    slot("uden-live", "14:10", { stagesCompleted: 1 }), slot("uden-koert", "12:00", { stagesCompleted: 1 }),
    slot("eget-koert", "10:00", { riderIds: ["a"], entered: true, stagesCompleted: 1 }),
    slot("alle-udgaaet", "09:00", { entered: true, stagesCompleted: 1 }),
    slot("mangler-ryttere", "17:00"),
  ]);
  assert.deepEqual(ids(day.rest), ["mangler-ryttere", "eget-koert", "alle-udgaaet", "uden-live", "uden-koert"]);
});

test("et etapeløb, der er startet uden holdets ryttere, er ikke holdets næste løb (#9723)", () => {
  const day = build([
    slot("startet", "17:00", { stageNumber: 5, totalStages: 8, stagesCompleted: 4 }),
    slot("mit", "18:00", { riderIds: ["a"], entered: true }),
  ]);
  assert.equal(day.lead?.race.raceId, "mit");
  assert.equal(day.rest[0].open, false, "truppen er låst, så siden beder ikke om en udtagelse");
  assert.equal(build([slot("startet", "17:00", { stageNumber: 5, stagesCompleted: 4 })]).ownToday, false);
});

test("alle holdets ryttere er udgået: løbet er ikke længere holdets næste (#9723)", () => {
  const day = build([slot("alle-ude", "17:00", { stageNumber: 5, stagesCompleted: 4, entered: true })]);
  assert.equal(day.lead, null);
  assert.equal(day.rest[0].open, false);
  assert.equal(day.ownToday, true, "holdet havde ryttere med, så det er stadig holdets løb");
});

test("to etaper samme dag i et løb, der ikke er begyndt: der kan stadig udtages til begge", () => {
  const two = (first: string, second: string) => build([slot("nyt", first, { totalStages: 5 }), slot("nyt", second, { stageNumber: 2, totalStages: 5 })]);
  const before = two("17:00", "19:00");
  assert.equal(before.lead?.race.stageNumber, 1);
  assert.deepEqual(before.rest.map((r) => [r.stageNumber, r.open]), [[2, true]]);
  const during = two("14:15", "19:00");
  assert.equal(during.lead, null, "1. etape kører uden holdet, så 2. etape er lukket");
});

test("kendes gruppen ikke for alle holdets ryttere, påstås intet om feltet (#9723)", () => {
  const groups = [{ groupId: "peloton-0", km: 80, gapS: 0, size: 100, front: true, peloton: true, mine: ["a"], riderIds: ["a"] }] as ReplayGroup[];
  const known = (ownIds: string[], out: string[] = []) => liveGroups(groups, { isBreakaway: () => false, ownIds, outIds: new Set(out) }).pelotonKnown;
  assert.equal(known(["a"]), true);
  assert.equal(known(["a", "b"]), false);
  assert.equal(known(["a", "b"], ["b"]), true, "en udgået rytter skal ikke være i en gruppe");
});

test("ingen gruppe har hul 0 mellem to målinger: den forreste vises stadig med afstand (#9723)", () => {
  const groups = [
    { groupId: "peloton-0", km: 39, gapS: 296, size: 161, front: false, peloton: true, mine: ["a"], riderIds: ["a"] },
    { groupId: "breakaway-0", km: 41.6, gapS: 3, size: 7, front: false, peloton: false, mine: [], riderIds: [] },
  ] as ReplayGroup[];
  const live = liveGroups(groups, { isBreakaway: (g) => g.groupId.startsWith("breakaway"), ownIds: ["a"] });
  assert.equal(live.gap?.name, "breakaway");
  assert.equal(live.gap?.seconds, 293);
  assert.deepEqual(live.marks.map((m) => m.name), ["breakaway", "peloton"]);
});

test("alle udgår på en etape, der stadig afspilles: løbets næste etape røber det ikke (#9723)", () => {
  const stages = (first: string) => [
    slot("etapeløb", first, { stageNumber: 4, totalStages: 6, stagesCompleted: 4, riderIds: ["a"], entered: true }),
    slot("etapeløb", "17:00", { stageNumber: 5, totalStages: 6, stagesCompleted: 4, entered: true, outEarlier: [{ riderId: "a", stage: 4 }] }),
  ];
  const playing = build(stages("14:15"));
  assert.deepEqual(playing.rest.map((r) => [r.stageNumber, r.open, r.riderIds]), [[5, true, ["a"]]]);
  const after = build(stages("12:00"));
  assert.equal(after.rest.find((r) => r.stageNumber === 5)?.open, false, "når etapen er vist færdig, må siden sige det");
});
