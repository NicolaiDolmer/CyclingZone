// #8419 · I dag-linjen: hvilke løb står på den, i hvilken rækkefølge og med hvilken etape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { racesAround, todayRaces, type StageTime } from "./todayLineModel.ts";
import type { SeasonRace } from "../../lib/planningWorkbench.ts";

const TODAY = "2026-12-25";
const dates = new Map([[1, "2026-12-24"], [2, TODAY], [3, "2026-12-26"]]);
const race = (id: string, more: Partial<SeasonRace> = {}): SeasonRace => ({
  id, name: id, raceClass: "Class1", stages: 1, status: "scheduled", stagesCompleted: 0, lineupLocked: false,
  gameDayStart: 2, gameDayEnd: 2, sizeMin: 6, sizeMax: 6, ...more,
});
const at = (race_id: string, stage_number: number, scheduled_at: string): StageTime => ({ race_id, stage_number, scheduled_at });
const list = (races: SeasonRace[], times: StageTime[], counts: Record<string, number> = {}, withdrawn: string[] = [], injured: Record<string, number> = {}) =>
  todayRaces(races, times, TODAY, new Map(Object.entries(counts)), new Set(withdrawn), new Map(Object.entries(injured)));

test("kun løb, hvis periode dækker i dag, slås op", () => {
  const races = [race("i-dag"), race("i-morgen", { gameDayStart: 3, gameDayEnd: 3 }), race("etapeloeb", { gameDayStart: 1, gameDayEnd: 3, stages: 2 })];
  assert.deepEqual(racesAround(races, dates, TODAY), ["i-dag", "etapeloeb"]);
});

test("løbene står efter starttid, med løbslistens status", () => {
  const items = list([race("sen"), race("tidlig"), race("ude")],
    [at("sen", 1, "2026-12-25T18:00:00Z"), at("tidlig", 1, "2026-12-25T11:00:00Z"), at("ude", 1, "2026-12-25T16:00:00Z")],
    { sen: 3, tidlig: 6, ude: 6 }, ["ude"]);
  assert.deepEqual(items.map((i) => [i.race.id, i.readiness.state, i.readiness.missing]), [["tidlig", "ready", 0], ["ude", "withdrawn", 0], ["sen", "missing", 3]]);
  assert.equal(items[0].stage, null); // et endagsløb har intet etapenummer
});

test("en skadet rytter tæller ikke med i en fuld trup", () => {
  const [item] = list([race("a")], [at("a", 1, "2026-12-25T11:00:00Z")], { a: 6 }, [], { a: 1 });
  assert.equal(item.readiness.state, "missing");
  assert.equal(item.readiness.injured, 1);
});

test("et etapeløb på hviledag står ikke på linjen", () => {
  const tour = race("tour", { stages: 2, gameDayStart: 1, gameDayEnd: 3, stagesCompleted: 1 });
  assert.deepEqual(list([tour], [at("tour", 1, "2026-12-24T11:00:00Z"), at("tour", 2, "2026-12-26T11:00:00Z")]), []);
});

test("hviledagen kendes, før tiderne er hentet", () => {
  const tour = race("tour", { stages: 2, gameDayStart: 1, gameDayEnd: 3 });
  assert.deepEqual(racesAround([{ ...tour, restGameDays: [2] }], dates, TODAY), []);
  assert.deepEqual(racesAround([{ ...tour, restGameDays: [3] }], dates, TODAY), ["tour"]);
});

test("flere løbsdage på samme dato: et hul mellem etaperne er ikke en hviledag", () => {
  const many = new Map([[10, "2026-12-24"], [11, TODAY], [12, TODAY], [13, TODAY], [14, TODAY], [15, TODAY], [16, "2026-12-26"]]);
  const tour = race("tour", { stages: 5, gameDayStart: 10, gameDayEnd: 16 });
  assert.deepEqual(racesAround([{ ...tour, restGameDays: [14, 15] }], many, TODAY), ["tour"], "etaper på 11-13 i dag");
  assert.deepEqual(racesAround([{ ...tour, restGameDays: [11, 12, 13, 14, 15] }], many, TODAY), [], "hele datoen er uden etape");
  // Løbet starter midt på datoen: dagene før starten hører ikke til løbet.
  assert.deepEqual(racesAround([{ ...tour, gameDayStart: 14, restGameDays: [] }], many, TODAY), ["tour"]);
});

test("kunne tiderne ikke hentes, står løbene uden klokkeslæt i stedet for at forsvinde", () => {
  const items = todayRaces([race("b"), race("a", { stages: 3 })], null, TODAY, new Map([["b", 6]]), new Set(), new Map());
  assert.deepEqual(items.map((i) => [i.race.id, i.startAt, i.stage, i.readiness.state]), [["a", null, null, "missing"], ["b", null, null, "ready"]]);
});

test("to etaper samme dag: løbet står én gang med den næste, der ikke er kørt", () => {
  const times = [at("tour", 2, "2026-12-25T15:00:00Z"), at("tour", 1, "2026-12-25T09:00:00Z")];
  const stage = (stagesCompleted: number) => list([race("tour", { stages: 2, stagesCompleted })], times).map((i) => i.stage);
  assert.deepEqual([stage(0), stage(1), stage(2)], [[1], [2], [2]]);
});

test("dagen er dansk tid, også omkring midnat", () => {
  const races = [race("sen-aften"), race("naeste-dag")];
  assert.deepEqual(list(races, [at("sen-aften", 1, "2026-12-25T22:30:00Z"), at("naeste-dag", 1, "2026-12-25T23:30:00Z")]).map((i) => i.race.id), ["sen-aften"]);
});
