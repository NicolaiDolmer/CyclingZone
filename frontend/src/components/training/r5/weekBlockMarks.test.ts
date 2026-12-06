// #7947 (ejer 5/12, ugeblokke mockup A): laasen og "Taken by race" vises i selve ugegitteret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dayHasLockedPass, isLockedPass, takenSessions, weekCells, weekPlacement } from "./programR5Model.ts";
import type { ProgramWeekDays } from "../../../lib/trainingPrograms.ts";

const W = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const day = (slots: (string | null)[], lockSlot: number | null) => ({ slots, lockSlot }) as unknown as ProgramWeekDays[string];

test("the locked pass is the field whose source is the day's locked priority", () => {
  assert.equal(isLockedPass({ kind: "session", session: "tempo", changed: false }, 0, 0), true);
  assert.equal(isLockedPass({ kind: "session", session: "tempo", changed: false }, 1, 0), false);
  // A race moved the locked pass to field 3: the mark follows the pass, not the field.
  assert.equal(isLockedPass({ kind: "session", session: "tempo", changed: false, sourceSlot: 0 }, 3, 0), true);
  assert.equal(isLockedPass({ kind: "ran", session: "tempo", sourceSlot: 0 }, 3, 0), true);
  assert.equal(isLockedPass({ kind: "race" }, 0, 0), false);
  assert.equal(isLockedPass({ kind: "session", session: "tempo", changed: false }, 0, null), false);
});

test("a closed day shows the lock only when the locked pass actually stands in a field", () => {
  const days: ProgramWeekDays = { sat: day(["tempo", "endurance", "technique", "recovery", "endurance"], 0) };
  const cellsFor = (races: number[], extra: Partial<Parameters<typeof weekCells>[0]> = {}) => weekCells({
    days, draft: {}, weekdays: W, todayWeekday: "sat", raceToday: new Set(), lockedToday: new Set(),
    placements: { sat: weekPlacement(0, races) }, ...extra,
  })[W.indexOf("sat")];
  assert.equal(dayHasLockedPass(cellsFor([2]), 0), true, "one race: the locked pass stands");
  assert.equal(dayHasLockedPass(cellsFor([0, 1, 2, 3, 4]), 0), false, "every field is a race: no lock");
  assert.equal(dayHasLockedPass(cellsFor([2]), null), false, "no locked pass: no lock");
  // Today, the locked pass sits on a pending field: it does not stand, so no lock.
  const pending = cellsFor([], { raceToday: new Set(), pendingToday: new Set([0]) });
  assert.equal(pending[0].kind, "unavailable");
  assert.equal(dayHasLockedPass(pending, 0), false, "locked pass on a pending field today: no lock");
});

test("what the races took uses the same lookup as field priority, an empty field reads as rest", () => {
  const days: ProgramWeekDays = { sat: day(["tempo", "endurance", null, "recovery", "endurance"], 0) };
  assert.deepEqual(takenSessions(days, {}, "sat", [1]), ["endurance"]);
  assert.deepEqual(takenSessions(days, {}, "sat", [2]), ["rest"], "an empty taken field keeps the line, as Rest");
  assert.deepEqual(takenSessions(days, { "sat:1": "sprint" }, "sat", [1]), ["sprint"], "an unsaved draft wins");
  assert.deepEqual(takenSessions(days, {}, "sat", []), []);
});
