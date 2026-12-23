import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSeasonChangePage, parseSeasonChangeStatus, statusBehindFlag } from "./seasonChange.ts";

const STATUS = { visible: true, started: false, change_at: "2026-12-26T16:00:00.000Z", from_season: 6, to_season: 7 };
const TIMELINE = {
  train_now: true, divisions: true, form_target: 50, fatigue_start: 20, injuries_cleared: true, wages_paid: true,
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

test("#9785 status: kan kontakten ikke læses, beholdes det, siden ved, så linjen ikke forsvinder midt i skiftet", async () => {
  const known = { started: true, changeAt: STATUS.change_at, fromSeason: 6, toSeason: 7 };
  const fresh = { ...known, started: false };
  let asked = 0;
  const read = async () => { asked += 1; return fresh; };
  assert.equal(await statusBehindFlag(undefined, known, read), known);
  assert.equal(await statusBehindFlag(false, known, read), null, "slukket: linjen er væk");
  assert.equal(asked, 0, "serveren spørges kun, når kontakten er tændt");
  assert.equal(await statusBehindFlag(true, known, read), fresh);
});

test("#9785 side: holdets linjer og rækkefølgen læses", () => {
  const todo = [
    { key: "contracts", count: 4 },
    { key: "youth_riders", squad: "junior", riders: 3, needed: 6 },
    { key: "youth_train_only", squad: "u23" },
    { key: "wages", missing: 293_411, emergency_loan: true },
  ];
  const page = parseSeasonChangePage({ ...STATUS, todo, timeline: TIMELINE });
  assert.deepEqual(page?.todo, todo);
  assert.deepEqual(page?.timeline, TIMELINE);
  assert.equal(page?.toSeason, 7);
  assert.equal(parseSeasonChangePage({ visible: false }), null);
});

test("#9785 side: tal, der ikke kunne hentes, er noget andet end ingen linjer", () => {
  assert.equal(parseSeasonChangePage({ ...STATUS, todo: null, timeline: TIMELINE })?.todo, null);
  assert.deepEqual(parseSeasonChangePage({ ...STATUS, todo: [], timeline: TIMELINE })?.todo, []);
});

test("#9785 side: en linje fra en nyere server springes over, men en ødelagt linje er en fejl", () => {
  assert.deepEqual(parseSeasonChangePage({ ...STATUS, todo: [{ key: "noget_nyt" }, { key: "contracts", count: 1 }], timeline: TIMELINE })?.todo, [{ key: "contracts", count: 1 }]);
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [{ key: "contracts" }], timeline: TIMELINE }));
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [{ key: "youth_riders", squad: "senior", riders: 1, needed: 6 }], timeline: TIMELINE }));
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: "ingen", timeline: TIMELINE }));
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [], timeline: { ...TIMELINE, first_race_at: 5 } }));
  invalid(() => parseSeasonChangePage({ ...STATUS, todo: [] }));
});
