import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ownRaceRange } from "./ownRaceDates.ts";

const savedTz = process.env.TZ;
test.after(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });
const inZone = (zone: string, ...args: Parameters<typeof ownRaceRange>) => { process.env.TZ = zone; return ownRaceRange(...args); };

test("#9090: datoerne ved siden af starttiden følger spillerens eget ur", () => {
  const race = ["2026-12-25", "2026-12-28", "2026-12-25T14:00:00Z", "2026-12-28T14:00:00Z"] as const;
  assert.deepEqual(inZone("Australia/Sydney", ...race), ["2026-12-26", "2026-12-29"]);
  assert.deepEqual(inZone("Europe/Copenhagen", ...race), ["2026-12-25", "2026-12-28"]);
  assert.deepEqual(inZone("America/Los_Angeles", ...race), ["2026-12-25", "2026-12-28"]);
});

test("#9090: slutdatoen regnes ud fra sidste etapes eget klokkeslæt", () => {
  // Første etape kl. 11, sidste kl. 15 dansk tid: sidste etape er efter midnat i Sydney.
  assert.deepEqual(inZone("Australia/Sydney", "2026-12-28", "2026-12-31", "2026-12-28T10:00:00Z", "2026-12-31T14:00:00Z"), ["2026-12-28", "2027-01-01"]);
  // Første etape kl. 18, sidste kl. 12 dansk tid.
  assert.deepEqual(inZone("Australia/Sydney", "2027-01-07", "2027-01-09", "2027-01-07T17:00:00Z", "2027-01-09T11:00:00Z"), ["2027-01-08", "2027-01-09"]);
  // Sommertiden begynder i Danmark midt i løbet: begge etaper kl. 14 dansk tid.
  assert.deepEqual(inZone("Australia/Sydney", "2027-03-25", "2027-03-28", "2027-03-25T13:00:00Z", "2027-03-28T12:00:00Z"), ["2027-03-26", "2027-03-28"]);
  // Én dansk løbsdag, to dage på spillerens ur, og omvendt ingen periode på én dag.
  assert.deepEqual(inZone("Australia/Sydney", "2027-01-21", "2027-01-21", "2027-01-21T11:00:00Z", "2027-01-21T17:00:00Z"), ["2027-01-21", "2027-01-22"]);
  assert.equal(inZone("Europe/Copenhagen", "2027-01-21", "2027-01-21", "2027-01-21T11:00:00Z", "2027-01-21T17:00:00Z"), null);
});

test("#9090: etaper på forskellige klokkeslæt hen over et månedsskifte, zone for zone", () => {
  // Første etape 28/12 kl. 11, sidste 31/12 kl. 18 dansk tid.
  const race = ["2026-12-28", "2026-12-31", "2026-12-28T10:00:00Z", "2026-12-31T17:00:00Z"] as const;
  for (const zone of ["Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland"]) assert.deepEqual(inZone(zone, ...race), ["2026-12-28", "2027-01-01"], zone);
  for (const zone of ["Europe/Copenhagen", "America/New_York"]) assert.deepEqual(inZone(zone, ...race), ["2026-12-28", "2026-12-31"], zone);
  // Omvendt: første etape 30/12 kl. 18, sidste 2/1 kl. 11 dansk tid.
  const back = ["2026-12-30", "2027-01-02", "2026-12-30T17:00:00Z", "2027-01-02T10:00:00Z"] as const;
  for (const zone of ["Asia/Tokyo", "Australia/Sydney", "Pacific/Auckland"]) assert.deepEqual(inZone(zone, ...back), ["2026-12-31", "2027-01-02"], zone);
  for (const zone of ["Europe/Copenhagen", "America/New_York"]) assert.deepEqual(inZone(zone, ...back), ["2026-12-30", "2027-01-02"], zone);
});

test("#9090: kendes sidste etapes tidspunkt ikke, vises der aldrig en forkert periode", () => {
  const race = ["2026-12-25", "2026-12-28", "2026-12-25T14:00:00Z", null] as const;
  assert.deepEqual(inZone("Europe/Copenhagen", ...race), ["2026-12-25", "2026-12-28"]);
  assert.equal(inZone("Australia/Sydney", ...race), null);
  assert.deepEqual(inZone("Australia/Sydney", "2026-12-25", "2026-12-28", null, null), ["2026-12-25", "2026-12-28"]);
  assert.equal(inZone("Australia/Sydney", null, null, null, null), null);
});

test("#9090: Planlægning bruger perioden på linjen med starttiden", () => {
  const page = readFileSync(new URL("../components/planning/RaceWorkbench.tsx", import.meta.url), "utf8");
  assert.match(page, /ownRaceRange\(raceStart, raceEnd, data\?\.race\?\.scheduled_for, lastStart\)/);
});
