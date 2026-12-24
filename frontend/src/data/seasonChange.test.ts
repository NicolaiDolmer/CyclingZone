import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSeasonChangePage, parseSeasonChangeStatus, statusBehindFlag } from "./seasonChange.ts";

const STATUS = { visible: true, started: false, change_at: "2026-12-26T16:00:00.000Z", from_season: 6, to_season: 7 };
const TIMELINE = {
  train_now: true, divisions: true, form_target: 50, fatigue_reset: true, injuries_cleared: true, wages_paid: true,
  auctions_continue: false, midnight_training: true, race_free_day: "2026-12-27", youth_groups_ready: true,
  first_race_at: "2026-12-28T10:00:00+00:00", first_junior_race_at: "2026-12-28T14:20:00+00:00",
};
const invalid = (run: () => unknown) => assert.throws(run, { name: "DataError", kind: "invalid" });

test("#9785 status: usynligt skifte er null, ellers tidspunkt og sæsoner", () => {
  assert.equal(parseSeasonChangeStatus({ visible: false }), null);
  assert.deepEqual(parseSeasonChangeStatus(STATUS), { started: false, changeAt: STATUS.change_at, fromSeason: 6, toSeason: 7 });
});

test("#9785 status: et ufuldstændigt svar er en fejl, aldrig et gæt", () => {
  for (const bad of [null, {}, [], { ...STATUS, change_at: "lørdag" }, { ...STATUS, to_season: null }, { ...STATUS, started: "nej" }]) {
    invalid(() => parseSeasonChangeStatus(bad));
  }
});

test("#9785 status: kan kontakten ikke læses, er det en fejl og ikke 'slukket', så det gamle svar bliver stående", async () => {
  const status = { started: true, changeAt: STATUS.change_at, fromSeason: 6, toSeason: 7 };
  let asked = 0;
  const read = async () => { asked += 1; return status; };
  await assert.rejects(statusBehindFlag(undefined, read), { name: "DataError" });
  assert.equal(await statusBehindFlag(false, read), null, "slukket: linjen er væk");
  assert.equal(asked, 0, "serveren spørges kun, når kontakten er tændt");
  assert.equal(await statusBehindFlag(true, read), status);
});

test("#9785 side: holdets linjer og rækkefølgen læses", () => {
  const todo = [
    { key: "contracts", count: 4 },
    { key: "youth_riders", squad: "junior", riders: 3, needed: 6 },
    { key: "youth_train_only", squad: "u23" },
    { key: "wages", missing: 291_000, emergency_loan: true, with_bids: true },
  ];
  const page = parseSeasonChangePage({ ...STATUS, todo, todo_complete: true, timeline: TIMELINE });
  assert.deepEqual(page?.todo, todo);
  assert.deepEqual(page?.timeline, TIMELINE);
  assert.equal(page?.toSeason, 7);
  assert.equal(parseSeasonChangePage({ visible: false }), null);
});

test("#9785 side: tal, der ikke kunne hentes, er noget andet end ingen linjer", () => {
  assert.equal(parseSeasonChangePage({ ...STATUS, todo: null, todo_complete: false, timeline: TIMELINE })?.todo, null);
  assert.deepEqual(parseSeasonChangePage({ ...STATUS, todo: [], todo_complete: true, timeline: TIMELINE })?.todo, []);
});

test("#9785 side: en linje fra en nyere server springes over, men en ødelagt linje er en fejl", () => {
  assert.deepEqual(parseSeasonChangePage({ ...STATUS, todo: [{ key: "noget_nyt" }, { key: "contracts", count: 1 }], todo_complete: true, timeline: TIMELINE })?.todo, [{ key: "contracts", count: 1 }]);
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [{ key: "contracts" }], todo_complete: true, timeline: TIMELINE }));
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [{ key: "youth_riders", squad: "senior", riders: 1, needed: 6 }], todo_complete: true, timeline: TIMELINE }));
  const wages = { key: "wages", missing: 1000, emergency_loan: false };
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [wages], todo_complete: true, timeline: TIMELINE })); // uden with_bids ved siden ikke, hvilken sætning der er rigtig
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: "ingen", todo_complete: true, timeline: TIMELINE }));
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [], todo_complete: true, timeline: { ...TIMELINE, first_race_at: 5 } }));
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [], todo_complete: true }));
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [], timeline: TIMELINE })); // uden todo_complete ved siden ikke, om en linje mangler
});
