import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gameBoundaryText, gameDayAndTime, nextPauseCheckMs, parseAuctionSeasonChange, retireeAuctionLimit } from "./auctionSeasonChange.ts";

const CHANGE = "2026-12-26T16:00:00.000Z"; // Saturday 17:00 in Copenhagen
const at = (iso: string) => new Date(iso);

test("switch off: the answer has no season_change, and the page is as before", () => {
  for (const body of [null, {}, { min_hours: 1 }, { season_change: null }]) assert.equal(parseAuctionSeasonChange(body), null);
  assert.equal(retireeAuctionLimit(undefined, { minHours: 1 }, at("2026-12-26T15:00:00Z")), null);
});

test("the pause and its season are read from the server's answer", () => {
  assert.deepEqual(parseAuctionSeasonChange({ season_change: { paused: true, change_at: CHANGE, season: 7 } }),
    { paused: true, changeAt: Date.parse(CHANGE), season: 7 });
  assert.deepEqual(parseAuctionSeasonChange({ season_change: { paused: false, change_at: null, season: null } }),
    { paused: false, changeAt: null, season: null });
});

test("an open page asks again right after the change starts, often in the pause and rarely otherwise", () => {
  const change = { paused: false, changeAt: Date.parse(CHANGE), season: null };
  const wait = (iso: string, more = {}) => nextPauseCheckMs({ ...change, ...more }, Date.parse(iso));
  assert.equal(wait("2026-12-26T10:00:00Z"), 1_800_000);
  assert.equal(wait("2026-12-26T15:59:50Z"), 11_000);
  assert.equal(wait("2026-12-26T16:01:00Z"), 30_000);
  assert.equal(wait("2026-12-26T16:01:00Z", { paused: true }), 10_000);
  assert.equal(wait("2026-12-26T19:00:00Z"), 1_800_000);
  assert.equal(nextPauseCheckMs(null, 0), 1_800_000);
});

test("a rider who retires can be auctioned only while an auction can finish before the change", () => {
  const limit = (iso: string, minHours = 1) => retireeAuctionLimit(CHANGE, { minHours }, at(iso));
  assert.equal(limit("2026-12-24T15:00:00Z"), null); // even 48 hours is over in time
  assert.equal(limit("2026-12-25T12:00:00Z")?.possible, true);
  assert.equal(limit("2026-12-25T12:00:00Z")?.latestEndWall, "2026-12-26T16:59");
  assert.equal(limit("2026-12-26T14:59:00Z")?.possible, true);
  assert.equal(limit("2026-12-26T15:00:00Z")?.possible, false); // one hour would end at 17:00 sharp
  assert.equal(limit("2026-12-26T15:20:00Z", 0.5)?.possible, true); // a flash auction still can
  assert.equal(limit("2026-12-26T05:00:00Z", 12)?.possible, false); // a free agent needs 12 hours
  assert.equal(limit("2026-12-26T17:00:00Z")?.possible, false);
});

test("the time is written in the game's own clock", () => {
  assert.deepEqual(gameDayAndTime(at(CHANGE), "en"), { day: "Saturday", time: "17:00" });
  assert.deepEqual(gameDayAndTime(at(CHANGE), "da-DK"), { day: "l\u00f8rdag", time: "17:00" });
  assert.equal(gameDayAndTime(at(CHANGE), "fr").day, "samedi");
  assert.equal(gameBoundaryText(at(CHANGE)), "26/12 17:00");
});

test("the player texts exist in both languages", () => {
  for (const language of ["en", "da"]) {
    const texts = JSON.parse(readFileSync(new URL(`../../public/locales/${language}/auctions.json`, import.meta.url), "utf8")).seasonChange;
    assert.deepEqual(Object.keys(texts).sort(), ["paused", "pausedNoSeason", "pausedTimer", "retireeBefore", "retireeTooLate"]);
    assert.match(texts.paused, /\{season\}/);
    assert.match(texts.retireeBefore, /\{day\}.*\{time\}/);
  }
});
