import test from "node:test";
import assert from "node:assert/strict";
import { seasonDidNotStartIds } from "./seasonDidNotStart.ts";

const race = (id: string, stagesCompleted = 1) => ({ id, stagesCompleted, sizeMin: 6 });
const entered = (id: string, count: number) => Array.from({ length: count }, () => ({ race_id: id }));
const run = (over: Partial<Parameters<typeof seasonDidNotStartIds>[0]> = {}, asked: string[][] = []) => seasonDidNotStartIds({
  races: [race("short"), race("rode"), race("full"), race("empty"), race("future", 0), race("withdrawn")],
  entries: [...entered("short", 3), ...entered("rode", 5), ...entered("full", 7), ...entered("future", 2), ...entered("withdrawn", 2)],
  withdrawnIds: new Set(["withdrawn"]),
  pastSeason: false,
  teamCreatedAt: "2026-06-01T00:00:00Z",
  startOf: () => "2026-09-01T10:00:00Z",
  loadInField: async (ids) => { asked.push(ids); return new Map(ids.map((id) => [id, id === "rode"])); },
  ...over,
});

test("#8419: kun koerte loeb med for faa tilmeldte slaas op, og kun de, holdet ikke koerte, kommer med", async () => {
  const asked: string[][] = [];
  assert.deepEqual(await run({}, asked), ["short", "empty"]);
  assert.deepEqual(asked, [["short", "rode", "empty"]]);
});

test("#8419: i en tidligere saeson tjekkes ogsaa fulde trupper (en skadet rytter kunne koste starten)", async () => {
  const asked: string[][] = [];
  assert.deepEqual(await run({ pastSeason: true }, asked), ["short", "full", "empty"]);
  assert.deepEqual(asked, [["short", "rode", "full", "empty"]]);
});

test("#8419: et hold oprettet efter starten har ikke undladt at stille op, og intet slaas op", async () => {
  const asked: string[][] = [];
  assert.deepEqual(await run({ pastSeason: true, teamCreatedAt: "2026-10-01T00:00:00Z" }, asked), []);
  assert.deepEqual(asked, []);
});

test("#8419: fulde trupper koster intet opslag", async () => {
  const asked: string[][] = [];
  assert.deepEqual(await run({ races: [race("full")] }, asked), []);
  assert.deepEqual(asked, []);
});

test("#8419: fejler opslaget, vises loebene som foer, og fejlen meldes", async () => {
  const errors: unknown[] = [];
  assert.deepEqual(await run({ loadInField: async () => { throw new Error("db"); }, onError: (e) => errors.push(e) }), []);
  assert.equal(errors.length, 1);
});

test("#8419: mange loeb slaas op i grupper, saa svaret aldrig bliver skaaret af", async () => {
  const asked: string[][] = [];
  const races = Array.from({ length: 201 }, (_, i) => race(`r${i}`));
  const missing = await run({ races, entries: [], loadInField: async (ids) => { asked.push(ids); return new Map(ids.map((id) => [id, id !== "r150"])); } });
  assert.deepEqual(missing, ["r150"]);
  assert.deepEqual(asked.map((ids) => ids.length), [100, 100, 1]);
});
