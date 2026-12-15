import test from "node:test";
import assert from "node:assert/strict";
import { assertStoredSeasonTrainingCalendar } from "./seasonActivationCalendar9302.js";
import { makeFixtureSupabase } from "../scripts/dev/seasonCalendarGatesOffline.mjs";

const season = { id: "s7", number: 7, start_date: "2026-12-27" };

function fixture() {
  const raceDates = Array.from({ length: 27 }, (_, offset) =>
    new Date(Date.UTC(2026, 11, 28 + offset, 12)).toISOString());
  const teams = [{
    id: "manager", user_id: "user", league_division_id: "d1", junior_league_division_id: "junior",
    is_ai: false, is_bank: false, is_frozen: false, is_test_account: false, parked_at: null,
  }];
  const races = [
    { id: "senior-race", season_id: season.id, league_division_id: "d1" },
    { id: "junior-race", season_id: season.id, league_division_id: "junior" },
  ];
  const race_stage_schedule = raceDates.map((scheduled_at, index) => ({
    race_id: "senior-race", stage_number: index + 1, scheduled_at, game_day: index * 5 + 4,
  }));
  race_stage_schedule.push({ race_id: "junior-race", stage_number: 1, scheduled_at: raceDates[0], game_day: 0 });
  return { teams, races, race_stage_schedule };
}

function readOnlyClient(tables) {
  const mock = makeFixtureSupabase(tables);
  return { from(table) {
    const query = mock.from(table);
    query.not = (column, operator, value) => {
      assert.deepEqual([column, operator, value], ["user_id", "is", null]);
      return query;
    };
    return query;
  } };
}

test("S10/S11 activation prerequisite (#9302): a saved calendar passes twice, including sparse youth dates", async () => {
  const state = fixture();
  const before = structuredClone(state);
  const supabase = readOnlyClient(state);
  await assertStoredSeasonTrainingCalendar({ supabase, season });
  await assertStoredSeasonTrainingCalendar({ supabase, season });
  assert.deepEqual(state, before);
});

test("S9 activation prerequisite (#9302): reject four/six senior slots and a youth race on Sunday", async () => {
  for (const [index, edit, expected] of [
    [0, { game_day: 3 }, /senior\/d1 2026-12-28.*count 4/],
    [0, { game_day: 5 }, /senior\/d1 2026-12-28.*count 6/],
    [27, { scheduled_at: "2026-12-27T12:00:00Z" }, /junior\/junior 2026-12-27.*count 1/],
    [27, { game_day: null }, /junior\/junior 2026-12-28.*count 1/],
  ]) {
    const tables = fixture();
    Object.assign(tables.race_stage_schedule[index], edit);
    await assert.rejects(() => assertStoredSeasonTrainingCalendar({ supabase: readOnlyClient(tables), season }), expected);
  }
});
