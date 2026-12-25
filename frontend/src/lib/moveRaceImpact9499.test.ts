import test from "node:test";
import assert from "node:assert/strict";
import { moveRaceRows, raceStartLabel, type MoveRace } from "./moveRaceImpact9499.ts";

const savedTz = process.env.TZ;
test.before(() => { process.env.TZ = "America/Los_Angeles"; });
test.after(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

const race = (raceId: string, ridersLeft: number): MoveRace => ({ raceId, name: raceId, startsAt: "2026-12-17T14:00:00Z", ridersLeft });

test("#9499: højst tre løb nævnes, resten tælles, men et løb under seks ryttere skjules aldrig", () => {
  const impact = { locked: null, minRiders: 6, races: [race("a", 7), race("b", 7), race("c", 6), race("d", 7), race("e", 5)] };
  const rows = moveRaceRows(impact);
  assert.equal(rows.total, 5);
  assert.deepEqual(rows.shown.map((r) => r.raceId), ["a", "b", "e"]);
  assert.equal(rows.more, 2);
  assert.deepEqual(rows.short.map((r) => r.raceId), ["e"], "seks ryttere er nok");
});

test("#9499: mange løb under seks ryttere fylder højst seks rækker", () => {
  const rows = moveRaceRows({ locked: null, minRiders: 6, races: Array.from({ length: 40 }, (_, i) => race(`r${i}`, 5)) });
  assert.deepEqual([rows.shown.length, rows.more, rows.total], [6, 34, 40]);
});

test("#9499: en låst rytter mister ingen løb, og manglende svar viser intet", () => {
  assert.equal(moveRaceRows({ locked: { errorCode: "x" }, minRiders: 6, races: [race("a", 5)] }).total, 0);
  assert.equal(moveRaceRows(null).total, 0);
});

test("#9499: starttiden er managerens egen tid, som på Dashboard (#9090)", () => {
  assert.match(raceStartLabel("2026-12-17T14:00:00Z", "en"), /17.*06:00$/);
  assert.equal(raceStartLabel(null, "en"), "");
});
