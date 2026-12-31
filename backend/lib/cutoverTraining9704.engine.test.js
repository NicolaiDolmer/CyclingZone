// #9704: the season cutover promotes a team at 17, and the date is settled at midnight. The team
// then stands in another division than the one it raced in. The production engine must still find
// the race its riders rode, or they would get a rest day instead of their race development.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runTeamTrainingDay } from './dailyTrainingEngine.js';
import { createTrainNowPressMemory } from './trainNowPressMemory.js';
import { runTrainNow } from './trainNow.js';
import {
  createFake, DATE1, DAYS1, EVENING_AT, press, PRESS_AT, SEASON, seedState, stateDigest, TEAM,
} from './trainNowSameResult7982.harness.js';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NEXT_DIVISION = id(11);
const ENTERED = [1, 3];

/** The night's settlement of the date, called as trainingDateClose.js calls the engine. */
async function settle({ moved = false, racesByDate, memory = null }) {
  const state = seedState({ entered: ENTERED, stageRun: true });
  if (moved) {
    state.teams[0].league_division_id = NEXT_DIVISION;
    // The new division has a race on the same race day too; the team's riders were not in it.
    state.races.push({ ...state.races[0], id: id(850), league_division_id: NEXT_DIVISION });
    state.race_stage_schedule.push({ race_id: id(850), stage_number: 1, game_day: 43, scheduled_at: `${DATE1}T15:00:00Z` });
  }
  const { supabase, unsupported } = createFake(state);
  const roster = state.riders.map(row => row.id);
  await supabase.rpc('register_training_date_work', { p_team_id: TEAM, p_season_id: SEASON.id, p_tick_date: DATE1,
    p_game_days: DAYS1, p_expected_rider_ids: roster, p_registered_at: EVENING_AT.toISOString() });
  const shared = memory ? { pressReads: true, pressMemory: createTrainNowPressMemory(), pressRuns: memory === 'planned' ? DAYS1.map(gameDay => ({ gameDay, riderIds: roster })) : [] } : {};
  for (const gameDay of DAYS1) {
    await runTeamTrainingDay({ supabase, teamId: TEAM, seasonId: SEASON.id, seasonNumber: SEASON.number, now: EVENING_AT, tickDateOverride: DATE1,
      gameDay, dateGameDays: DAYS1, executedBy: 'assistant', eligibleRiderIds: roster, unresolvedSlotsByRider: {}, deadlineReached: false,
      deadlineAt: '2026-11-10T01:00:00Z', ...shared, ...(racesByDate === undefined ? {} : { racesByDate }) });
  }
  assert.deepEqual(unsupported, []);
  const results = { abilities: state.rider_derived_abilities, condition: state.rider_condition, scores: state.rider_training_scores,
    ticks: state.training_rider_ticks, raceHistory: state.rider_ability_race_day_history };
  return structuredClone(results);
}

// null = one full read per race day; planned/unplanned = the shared memory with and without the races fetched ahead.
for (const memory of [null, 'planned', 'unplanned']) {
  test(`#9704 engine: a promoted team's riders keep the race they rode (memory: ${memory})`, async () => {
    const stayed = await settle({ memory });
    assert.equal(stayed.ticks.length, 6 * DAYS1.length);
    assert.deepEqual(await settle({ moved: true, racesByDate: true, memory }), stayed);
    // Why the option exists: the team's present division does not know the race.
    assert.notDeepEqual(await settle({ moved: true, memory }), stayed);
    // And a team that did not move gets the same result either way.
    assert.deepEqual(await settle({ racesByDate: true, memory }), stayed);
  });
}

test('#9704 engine: "Train now" after the opening finds the race by the date as well', async () => {
  const play = async (moved) => {
    const state = seedState({ entered: ENTERED, stageRun: true });
    const team = structuredClone(state.teams[0]);
    if (moved) state.teams[0].league_division_id = NEXT_DIVISION;
    const fake = createFake(state);
    const args = moved ? { planSeasonId: id(6) } : {};
    if (moved) state.training_plans.push(...state.training_plans.map(row => ({ ...row, season_id: id(6) })));
    const answer = moved
      ? await runTrainNow({ supabase: fake.supabase, team, season: SEASON, isBetaTester: true, now: PRESS_AT, logger: { info() {}, warn() {}, error() {} },
        loadDaySpans: async () => new Map(), confirmedShortRaceIds: state.races.map(row => row.id), ...args })
      : await press(state, fake);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    state.teams[0].league_division_id = team.league_division_id;
    state.training_plans = state.training_plans.filter(row => row.season_id === SEASON.id);
    return stateDigest(state);
  };
  assert.equal(await play(true), await play(false));
});
