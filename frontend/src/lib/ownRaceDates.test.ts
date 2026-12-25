import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ownRaceDate } from "./ownRaceDates.ts";

const savedTz = process.env.TZ;
test.after(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

test("#9090: datoerne ved siden af starttiden følger spillerens eget ur", () => {
  const start = "2026-12-25T14:00:00Z"; // 15.00 dansk tid
  const at = (zone: string) => { process.env.TZ = zone; return ["2026-12-25", "2026-12-28"].map((d) => ownRaceDate(d, start)); };
  assert.deepEqual(at("Australia/Sydney"), ["2026-12-26", "2026-12-29"]);
  assert.deepEqual(at("Europe/Copenhagen"), ["2026-12-25", "2026-12-28"]);
  assert.deepEqual(at("America/Los_Angeles"), ["2026-12-25", "2026-12-28"]);
  assert.equal(ownRaceDate("2026-12-25", null), "2026-12-25");
});

test("#9090: Planlægning bruger dem på linjen med starttiden", () => {
  const page = readFileSync(new URL("../components/planning/RaceWorkbench.tsx", import.meta.url), "utf8");
  assert.match(page, /\[raceStart, raceEnd\]\.map\(\(day\) => formatShortDate\(ownRaceDate\(day, data\?\.race\?\.scheduled_for\)/);
});
