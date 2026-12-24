import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// #8419: skuffen i Form viste nøglen "terrain.flat" på flade etaper, fordi teksten manglede.
// Nøglerne er dem, serveren kan sende: terrainKey (plannerBoard.js) og CALENDAR_TERRAIN_BUCKETS (raceCalendar.js).
const KEYS = ["flat", "sprint", "cobbles", "hilly", "mountain", "itt", "ttt"];

for (const lang of ["en", "da", "es", "fr", "nl"]) {
  test(`planner: alle terræner har en tekst (${lang})`, () => {
    const { terrain } = JSON.parse(readFileSync(new URL(`../../../public/locales/${lang}/planner.json`, import.meta.url), "utf8"));
    assert.deepEqual(KEYS.filter((key) => !terrain[key]), []);
  });
}
