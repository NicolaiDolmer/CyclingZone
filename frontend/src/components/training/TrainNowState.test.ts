import test from "node:test";
import assert from "node:assert/strict";
import {
  TRAIN_NOW_OFF, parseTrainNowStatus, trainNowNoteKeys, trainNowPressCounts, trainNowRunGate,
  trainNowRaceNames, trainNowSaveErrorKey, trainNowWarnings, trainNowNeedsConfirm, trainNowInstantConfirm,
  trainNowPressDropped, trainNowPressLanded, trainNowConfirmIds, trainNowShortRacesToAsk, type TrainNowStatus,
} from "./TrainNowState.ts";
import { trainNowClock } from "./trainNowClock.ts";

const available: TrainNowStatus = {
  enabled: true, available: true, reason: null, tickDate: "2026-10-01", locked: false, lockedAt: null, settled: false,
  todayRaces: [], shortRaces: [], cannotStartRaceIds: [], instant: false,
};
const locked: TrainNowStatus = { ...available, available: false, reason: "locked", locked: true, lockedAt: "2026-10-01T06:00:00Z" };

test("an older backend or flag off gives the old page", () => {
  assert.deepEqual(parseTrainNowStatus(null), TRAIN_NOW_OFF);
  assert.deepEqual(parseTrainNowStatus({ enabled: false, available: true }), TRAIN_NOW_OFF);
  assert.deepEqual(parseTrainNowStatus({ enabled: "yes" }), TRAIN_NOW_OFF);
});

test("parse keeps only well-typed fields", () => {
  const parsed = parseTrainNowStatus({ enabled: true, available: true, reason: 3, locked: "x" });
  assert.equal(parsed.available, true);
  assert.equal(parsed.reason, null);
  assert.equal(parsed.locked, false);
});

test("run gate: flag off keeps the existing evening gate untouched", () => {
  const fallback = { trainedToday: false, dayClose: { open: false, opensAtHour: 20 } };
  assert.deepEqual(trainNowRunGate(TRAIN_NOW_OFF, fallback), fallback);
});

test("run gate: with the press, the gold button is open all date until the press", () => {
  const fallback = { trainedToday: false, dayClose: { open: false, opensAtHour: 20 } };
  assert.deepEqual(trainNowRunGate(available, fallback), { trainedToday: false, dayClose: { open: true, opensAtHour: 20 } });
  assert.equal(trainNowRunGate(locked, fallback).trainedToday, true);
  assert.equal(trainNowRunGate({ ...available, available: false, settled: true }, fallback).trainedToday, true);
});

test("note: helper before the press, locked after, settled in the evening", () => {
  assert.deepEqual(trainNowNoteKeys(available, null, null), ["trainNow.helper"]);
  assert.deepEqual(trainNowNoteKeys(locked, null, null), ["trainNow.locked"]);
  // #6006: the press says what it did right away: X trained now, Y waiting.
  assert.deepEqual(
    trainNowNoteKeys(locked, { settledRiderIds: ["a"], afterRaceRiderIds: ["b"], settledGameDays: [15] }, null),
    ["trainNow.pressResult", "trainNow.locked"],
  );
  assert.deepEqual(
    trainNowNoteKeys(locked, { settledRiderIds: ["a", "b"], afterRaceRiderIds: [], settledGameDays: [15] }, null),
    ["trainNow.pressResultAll", "trainNow.locked"],
  );
  // Nothing settled now (one race day kept for the evening, I4): no "trained now" claim.
  assert.deepEqual(
    trainNowNoteKeys(locked, { settledRiderIds: ["a"], afterRaceRiderIds: ["b"], settledGameDays: [] }, null),
    ["trainNow.locked", "trainNow.afterRace"],
  );
  assert.deepEqual(trainNowPressCounts({ settledRiderIds: ["a", "b"], afterRaceRiderIds: ["c"], settledGameDays: [1] }),
    { trained: 2, waiting: 1 });
  assert.deepEqual(trainNowNoteKeys({ ...locked, settled: true }, null, null), ["trainNow.settled"]);
  assert.deepEqual(trainNowNoteKeys(TRAIN_NOW_OFF, null, null), []);
});

test("note: server refusals map to short lines, unknown errors to a retry line", () => {
  assert.deepEqual(trainNowNoteKeys(available, null, "previous_date_open"), ["trainNow.previousOpen"]);
  assert.deepEqual(trainNowNoteKeys(available, null, "no_race_day_today"), ["trainNow.noRaceDay"]);
  assert.deepEqual(trainNowNoteKeys(available, null, "train_now_failed"), ["trainNow.error"]);
});

test("#9704: while the season cutover runs, the note says training is back soon, and nothing asks to press", () => {
  const opening = parseTrainNowStatus({ enabled: true, available: false, reason: "season_opening", openingSeason: 7, instant: true });
  assert.equal(opening.openingSeason, 7);
  assert.deepEqual(trainNowNoteKeys(opening, null, null), ["trainNow.seasonOpening"]);
  // Also with the explanation hidden: this is a state, not help text.
  assert.deepEqual(trainNowNoteKeys(opening, null, null, false, false), ["trainNow.seasonOpening"]);
  assert.equal(trainNowNeedsConfirm(opening), false);
  // A normal answer carries no season, and a malformed one is ignored.
  assert.equal("openingSeason" in parseTrainNowStatus({ enabled: true, available: true }), false);
  assert.equal("openingSeason" in parseTrainNowStatus({ enabled: true, openingSeason: "7" }), false);
});

test("#6139: the helper names today's race when there is one", () => {
  const withRace = { ...available, todayRaces: [{ id: "r1", name: "Tour A" }, { id: "r2", name: null }] };
  assert.deepEqual(trainNowNoteKeys(withRace, null, null), ["trainNow.helperRace"]);
  assert.equal(trainNowRaceNames(withRace), "Tour A");
  assert.deepEqual(parseTrainNowStatus({ enabled: true, todayRaces: [{ id: "r1", name: "Tour A" }, { name: "no id" }, null] }).todayRaces,
    [{ id: "r1", name: "Tour A" }]);
  assert.deepEqual(parseTrainNowStatus({ enabled: true }).todayRaces, []);
});

test("#6139: lock time in game time and the plan-lock save message", () => {
  assert.equal(trainNowClock("2026-10-01T07:12:00.000Z"), "09:12");
  assert.equal(trainNowClock(null), null);
  assert.equal(trainNowClock("nope"), null);
  assert.equal(trainNowSaveErrorKey("train_now_locked", "weekRhythmSaveFailed"), "trainNow.planLocked");
  assert.equal(trainNowSaveErrorKey("failed", "weekRhythmSaveFailed"), "weekRhythmSaveFailed");
  // #9435 "Én besked øverst": striben siger det, fladen viser ingen egen besked.
  assert.equal(trainNowSaveErrorKey("previous_date_settling", "weekRhythmSaveFailed"), null);
});

// #6740: warn (and ask) before a press that costs one of today's race starts.
test("parse: shortRaces from the server, malformed rows dropped", () => {
  const s = parseTrainNowStatus({ enabled: true, available: true, shortRaces: [
    { id: "leman", name: "Tour du Léman", fit: 5, min: 6 }, { name: "no id" }, null,
  ] });
  assert.deepEqual(s.shortRaces, [{ id: "leman", name: "Tour du Léman", fit: 5, entered: 5, min: 6, startsShort: false }]);
  assert.deepEqual(parseTrainNowStatus({ enabled: true }).shortRaces, []);
});

test("warnings: one line per short race, empty lineup has its own sentence", () => {
  const status = { ...available, shortRaces: [
    { id: "leman", name: "Tour du Léman", fit: 5, entered: 6, min: 6 }, { id: "x", name: "Race X", fit: 0, entered: 0, min: 6 },
    // Udtaget, men alle skadede: "kun 0 af 6 raske", ikke "ingen udtaget" (review #6742).
    { id: "y", name: "Race Y", fit: 0, entered: 3, min: 6 },
  ] };
  assert.deepEqual(trainNowWarnings(status), [
    { key: "trainNow.shortRace", params: { race: "Tour du Léman", fit: 5, min: 6 } },
    { key: "trainNow.shortRaceEmpty", params: { race: "Race X", fit: 0, min: 6 } },
    { key: "trainNow.shortRace", params: { race: "Race Y", fit: 0, min: 6 } },
  ]);
  assert.equal(trainNowNeedsConfirm(status), true);
});

test("warnings: none once the date is locked or the press is unavailable", () => {
  const short = [{ id: "leman", name: "Tour du Léman", fit: 5, entered: 6, min: 6 }];
  assert.deepEqual(trainNowWarnings({ ...locked, shortRaces: short }), []);
  assert.deepEqual(trainNowWarnings({ ...available, available: false, reason: "previous_date_open", shortRaces: short }), []);
  assert.equal(trainNowNeedsConfirm({ ...available, shortRaces: [] }), false);
  assert.equal(trainNowNeedsConfirm(TRAIN_NOW_OFF), false);
});

// #6740 regel B: holdet havde gulvet, skade tog det under: det starter med de raske.
test("warnings: a team that still starts short (rule B) gets its own sentence", () => {
  const status = { ...available, shortRaces: [{ id: "leman", name: "Tour du Léman", fit: 5, entered: 6, min: 6, startsShort: true }] };
  assert.deepEqual(trainNowWarnings(status), [{ key: "trainNow.shortRaceStarts", params: { race: "Tour du Léman", fit: 5, min: 6 } }]);
  assert.equal(trainNowNeedsConfirm(status), true);
  assert.equal(parseTrainNowStatus({ enabled: true, shortRaces: [{ id: "a", fit: 5, entered: 6, min: 6, startsShort: true }] }).shortRaces[0].startsShort, true);
});

// #7737 part 3: the screen copy with the instant switch on. Off stays exactly as it was.
const instantRace = { ...available, instant: true, todayRaces: [{ id: "r1", name: "Tour A" }] };

test("instant (#7737): parse reads only an exact true, off keeps the old page", () => {
  assert.equal(parseTrainNowStatus({ enabled: true, instant: true }).instant, true);
  assert.equal(parseTrainNowStatus({ enabled: true, instant: "on" }).instant, false);
  assert.equal(parseTrainNowStatus({ enabled: true }).instant, false);
  assert.equal(TRAIN_NOW_OFF.instant, false);
});

test("instant (#7737): the line under the button replaces the lock helper, also with a named race", () => {
  assert.deepEqual(trainNowNoteKeys(instantRace, null, null), ["trainNow.helperInstant"]);
  assert.deepEqual(trainNowNoteKeys({ ...available, instant: true }, null, null), ["trainNow.helperInstant"]);
  // #8430: with the bonus on, the line names it; the old lock model never mentions it.
  assert.deepEqual(trainNowNoteKeys({ ...available, instant: true }, null, null, true), ["trainNow.helperInstantBonus"]);
  assert.deepEqual(trainNowNoteKeys(available, null, null, true), ["trainNow.helper"]);
  assert.deepEqual(trainNowNoteKeys({ ...instantRace, instant: false }, null, null), ["trainNow.helperRace"], "off is unchanged");
});

test("instant (#7737): after the press the locked line is replaced, the press result stays", () => {
  const done = { ...instantRace, available: false, reason: "locked", locked: true, lockedAt: "2026-10-01T06:00:00Z" };
  assert.deepEqual(trainNowNoteKeys(done, null, null), ["trainNow.lockedInstant"]);
  assert.deepEqual(
    trainNowNoteKeys(done, { settledRiderIds: ["a"], afterRaceRiderIds: ["b"], settledGameDays: [15] }, null),
    ["trainNow.pressResultInstant", "trainNow.lockedInstant"],
  );
  assert.deepEqual(
    trainNowNoteKeys(done, { settledRiderIds: ["a", "b"], afterRaceRiderIds: [], settledGameDays: [15] }, null),
    ["trainNow.pressResultInstant", "trainNow.lockedInstant"],
  );
  // The new line already says racing riders settle after their stage: no second sentence about it.
  assert.deepEqual(
    trainNowNoteKeys(done, { settledRiderIds: ["a"], afterRaceRiderIds: ["b"], settledGameDays: [] }, null),
    ["trainNow.lockedInstant"],
  );
  assert.deepEqual(trainNowNoteKeys({ ...done, instant: false }, null, null), ["trainNow.locked"], "off is unchanged");
  assert.deepEqual(
    trainNowNoteKeys({ ...done, instant: false }, { settledRiderIds: ["a"], afterRaceRiderIds: ["b"], settledGameDays: [15] }, null),
    ["trainNow.pressResult", "trainNow.locked"], "off keeps the old result line",
  );
});

test("instant (#7737): only racing riders, all trained their free fields, still gets the result line", () => {
  const done = { ...instantRace, available: false, reason: "locked", locked: true };
  assert.deepEqual(
    trainNowNoteKeys(done, { settledRiderIds: [], afterRaceRiderIds: ["b"], settledGameDays: [15], instantRiderIds: ["b"] }, null),
    ["trainNow.pressResultInstant", "trainNow.lockedInstant"],
  );
});

test("instant (#7737): the result counts racing riders who trained their free fields, off counts as before", () => {
  const body = { settledRiderIds: ["a"], afterRaceRiderIds: ["b", "c", "d"], settledGameDays: [15], instantRiderIds: ["b", "c"] };
  assert.deepEqual(trainNowPressCounts(body, true), { trained: 3, waiting: 2 }, "a, b, c trained; b and c still race");
  assert.deepEqual(trainNowPressCounts(body, false), { trained: 1, waiting: 3 }, "off ignores instantRiderIds");
  assert.deepEqual(trainNowPressCounts({ ...body, settledRiderIds: [] }, true), { trained: 2, waiting: 2 }, "only racing riders trained");
  assert.deepEqual(trainNowPressCounts({ ...body, instantRiderIds: [] , settledRiderIds: [] }, true), null, "nobody trained");
  assert.deepEqual(trainNowPressCounts({ ...body, settledGameDays: [] }, true), null, "nothing settled now");
  assert.deepEqual(trainNowPressCounts({ settledRiderIds: ["a"], afterRaceRiderIds: ["b"] }, true), { trained: 1, waiting: 1 }, "an older body without instantRiderIds");
});

test("instant (#7737): the new dialog only when instant, available and a race is later today", () => {
  assert.equal(trainNowInstantConfirm(instantRace), true);
  assert.equal(trainNowNeedsConfirm(instantRace), true);
  assert.equal(trainNowInstantConfirm({ ...instantRace, todayRaces: [] }), false, "no race today, nothing to carry");
  assert.equal(trainNowInstantConfirm({ ...instantRace, instant: false }), false);
  assert.equal(trainNowNeedsConfirm({ ...instantRace, instant: false }), false, "off asks nothing new");
  assert.equal(trainNowInstantConfirm({ ...instantRace, available: false, reason: "locked", locked: true }), false);
  assert.equal(trainNowInstantConfirm(TRAIN_NOW_OFF), false);
  // Only a race with a stage still to run carries the fatigue: a race already run today asks nothing.
  const done = { ...instantRace, todayRaces: [{ id: "r1", name: "Tour A", stageRun: true }] };
  assert.equal(trainNowInstantConfirm(done), false, "today's stage already ran");
  assert.equal(trainNowNeedsConfirm(done), false);
  assert.equal(trainNowInstantConfirm({ ...done, todayRaces: [...done.todayRaces, { id: "r2", name: "Tour B" }] }), true, "one race still to run");
  assert.deepEqual(parseTrainNowStatus({ enabled: true, todayRaces: [{ id: "r1", name: "A", stageRun: true }, { id: "r2", name: "B", stageRun: "yes" }] }).todayRaces,
    [{ id: "r1", name: "A", stageRun: true }, { id: "r2", name: "B" }]);
  // The short-race warnings stay as they were, next to the new body.
  const short = { ...instantRace, shortRaces: [{ id: "r1", name: "Tour A", fit: 5, entered: 6, min: 6 }] };
  assert.equal(trainNowWarnings(short).length, 1);
});

test("#7982: a press whose answer never arrived counts as dropped, a real backend error does not", () => {
  assert.equal(trainNowPressDropped({ networkError: true, status: 0, data: null }), true);
  assert.equal(trainNowPressDropped({ status: 0, data: null }), true);
  assert.equal(trainNowPressDropped({ status: 502, data: null }), true);
  assert.equal(trainNowPressDropped({ status: 500, data: { error: "train_now_failed" } }), false);
  assert.equal(trainNowPressDropped({ status: 409, data: { error: "previous_date_open" } }), false);
});

test("#7982: after a drop, a locked or settled status means the press landed", () => {
  assert.equal(trainNowPressLanded(locked), true);
  assert.equal(trainNowPressLanded({ ...available, settled: true }), true);
  assert.equal(trainNowPressLanded(available), false);
  assert.equal(trainNowPressLanded(null), false);
});

test("#7982: the instant press never says 'could not be locked'", () => {
  assert.deepEqual(trainNowNoteKeys({ ...available, instant: true }, null, "network"), ["trainNow.errorInstant"]);
  assert.deepEqual(trainNowNoteKeys(available, null, "network"), ["trainNow.error"]);
});

// #8933: races the squad can never field are not the press's doing.
test("#8933 cannotStartRaceIds is parsed (strings only) and empty for an older backend", () => {
  assert.deepEqual(parseTrainNowStatus({ enabled: true, cannotStartRaceIds: ["u23", 4, null, "jun"] }).cannotStartRaceIds, ["u23", "jun"]);
  assert.deepEqual(parseTrainNowStatus({ enabled: true }).cannotStartRaceIds, []);
  assert.deepEqual(TRAIN_NOW_OFF.cannotStartRaceIds, []);
});

test("#8933 a status with only races the squad can never field asks nothing", () => {
  assert.equal(trainNowNeedsConfirm({ ...available, shortRaces: [], cannotStartRaceIds: ["u23"] }), false);
  assert.deepEqual(trainNowWarnings({ ...available, shortRaces: [], cannotStartRaceIds: ["u23"] }), []);
});

test("#8933 the press's yes covers the asked races plus the ones that can never start, once each", () => {
  assert.deepEqual(trainNowConfirmIds(["a", "u23"], ["u23", "jun"]), ["a", "u23", "jun"]);
  assert.deepEqual(trainNowConfirmIds([], []), []);
});

test("#8933 a 409 list is narrowed to what the player decides", () => {
  const listed = [
    { id: "a", name: "A", fit: 3, entered: 3, min: 6 },
    { id: "u23", name: "U", fit: 0, entered: 0, min: 6 },
  ];
  assert.deepEqual(trainNowShortRacesToAsk(listed, ["u23"]).map((r) => r.id), ["a"]);
  assert.deepEqual(trainNowShortRacesToAsk(listed, []).map((r) => r.id), ["a", "u23"]);
});
