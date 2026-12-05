// #9212 (ejer 5/12, mockup A): laasen og "Taken by race" vises i selve ugegitteret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isLockedPass } from "./programR5Model.ts";

test("the locked pass is the field whose source is the day's locked priority", () => {
  assert.equal(isLockedPass({ kind: "session", session: "tempo", changed: false }, 0, 0), true);
  assert.equal(isLockedPass({ kind: "session", session: "tempo", changed: false }, 1, 0), false);
  // A race moved the locked pass to field 3: the mark follows the pass, not the field.
  assert.equal(isLockedPass({ kind: "session", session: "tempo", changed: false, sourceSlot: 0 }, 3, 0), true);
  assert.equal(isLockedPass({ kind: "ran", session: "tempo", sourceSlot: 0 }, 3, 0), true);
  assert.equal(isLockedPass({ kind: "race" }, 0, 0), false);
  assert.equal(isLockedPass({ kind: "session", session: "tempo", changed: false }, 0, null), false);
});

test("the race field says what it took and that it is not made up, on all five languages", () => {
  const src = readFileSync(new URL("./ProgramWeekV2.tsx", import.meta.url), "utf8");
  assert.match(src, /data-testid="program-w1-taken"/);
  assert.match(src, /data-testid="program-w1-locked"/);
  for (const lang of ["en", "da", "es", "fr", "nl"]) {
    const json = JSON.parse(readFileSync(new URL(`../../../../public/locales/${lang}/trainingR5.json`, import.meta.url), "utf8"));
    for (const key of ["lockedPass", "takenByRace", "notMadeUp"]) assert.ok(json.programW1[key], `${lang} programW1.${key}`);
  }
});
