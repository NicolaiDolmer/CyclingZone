// #9334 (dirigent-review 9/12): `injuredSlotsToday` i frontenden (lib/training.js) er en kopi af
// motorens skaderegel `isInjuredOnRaceDay` og laeser kun `injury_race_days_left` / `injured_until`,
// ikke `injury_end_game_day`. Denne drift-test lader de to svare paa de samme input: rytterens
// tilstand, som motoren skriver den efter den sidst koerte loebsdag (injuryRaceDaysAfterRun, #9339),
// og hvert felt paa de naeste datoer. Afviger de, viser preview og I dag andre skadede pas end
// dem, motoren hviler.
import test from "node:test";
import assert from "node:assert/strict";

import { injuryRaceDaysAfterRun, isInjuredOnRaceDay } from "./injuryRaceDays.js";
import { injuredSlotsToday } from "../../frontend/src/lib/training.js";

const SLOTS = 5;
const SEASON = 6;
const TODAY = new Date("2026-12-09T12:00:00Z");
const FIRST_GAME_DAY = 41; // dagens foerste felt; loebsdag 40 er den sidst koerte
const dateAhead = (days) => new Date(TODAY.getTime() + days * 86_400_000).toISOString().slice(0, 10);

const engineSlots = (condition, daysAhead) => Array.from({ length: SLOTS }, (_, slot) => slot).filter((slot) =>
  isInjuredOnRaceDay({ condition, seasonId: SEASON, gameDay: FIRST_GAME_DAY + daysAhead * SLOTS + slot, tickDate: dateAhead(daysAhead) }));

test("loebsdagsaksen: frontendens skadede felter = motorens, for hver slut-loebsdag og de naeste datoer", () => {
  for (let end = FIRST_GAME_DAY - 3; end <= FIRST_GAME_DAY + 3 * SLOTS + 2; end += 1) {
    const left = injuryRaceDaysAfterRun({ endGameDay: end, lastRunGameDay: FIRST_GAME_DAY - 1 });
    const condition = {
      injured_until: dateAhead(Math.max(0, Math.floor((left - 1) / SLOTS))),
      injury_race_days_left: left,
      injury_end_game_day: end,
      injury_season_id: SEASON,
    };
    for (let daysAhead = 0; daysAhead <= 3; daysAhead += 1) {
      assert.deepEqual(injuredSlotsToday(condition, TODAY, SLOTS, daysAhead), engineSlots(condition, daysAhead),
        `slut-loebsdag ${end} (maerket ${left}), ${daysAhead} datoer frem`);
    }
  }
});

test("kalenderaksen (ingen loebsdagstal): hele datoer, samme svar som motoren", () => {
  for (let until = -1; until <= 3; until += 1) {
    const condition = { injured_until: dateAhead(until), injury_race_days_left: null, injury_end_game_day: null, injury_season_id: null };
    for (let daysAhead = 0; daysAhead <= 3; daysAhead += 1) {
      assert.deepEqual(injuredSlotsToday(condition, TODAY, SLOTS, daysAhead), engineSlots(condition, daysAhead),
        `skadet til ${dateAhead(until)}, ${daysAhead} datoer frem`);
    }
  }
});
