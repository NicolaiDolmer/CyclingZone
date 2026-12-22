// G8: training around the cutover (#9704). Nine managers press "Train now": three before 17:00,
// three while the season is changing, three after it has opened. Everybody else waits for the night.
//   --part=supported  is #9704 in the code under test at all?
//   --part=before | after | night
// cutover.mjs --press=yes does the presses during the cutover, through pressDuring below.
import { argument, openDatabase, openGame, result, run, S6, S7 } from './lib.mjs';

const DAY = '2026-12-26';
const TEAMS = `SELECT t.* FROM teams t JOIN league_divisions d ON d.id = t.league_division_id
  WHERE NOT t.is_ai AND NOT COALESCE(t.is_bank, false) AND NOT COALESCE(t.is_frozen, false) AND NOT COALESCE(t.is_test_account, false) AND t.parked_at IS NULL
    AND EXISTS (SELECT 1 FROM rehearsal.riders_before r WHERE r.team_id = t.id AND NOT r.is_retired) ORDER BY t.id LIMIT 3 OFFSET $1`;

/** What the button's route does (backend/routes/trainNow.js), with the same functions. */
async function press(supabase, team) {
  const { resolveTrainNowSeason } = await import('/app/backend/lib/trainingCutoverState9704.ts');
  const { runTrainNow } = await import('/app/backend/lib/trainNow.js');
  const { loadDayCloseSpans } = await import('/app/backend/lib/trainingDayCloseTrigger.js');
  const { data: activeSeason, error } = await supabase.from('seasons').select('id, number').eq('status', 'active').maybeSingle();
  if (error) throw error;
  const now = new Date();
  const target = await resolveTrainNowSeason({ supabase, activeSeason, team, now });
  const send = (confirmedShortRaceIds) => runTrainNow({ supabase, now, isBetaTester: false, loadDaySpans: loadDayCloseSpans, confirmedShortRaceIds,
    team: target.team, season: target.season, openingSeasonNumber: target.openingSeasonNumber, planSeasonId: target.planSeasonId, rosterCutoff: target.rosterCutoff });
  let answer = await send([]);
  if (answer.body?.error === 'short_races_confirm') answer = await send(answer.body.shortRaces.map(({ id }) => id));
  console.log('press', team.id, answer);
  return answer;
}

const pressTeams = async (db, supabase, offset) => {
  const answers = [];
  for (const team of await db.query(TEAMS, [offset])) answers.push(await press(supabase, team));
  if (answers.length !== 3) throw new Error('teams');
  return answers;
};

/** While the cutover runs: the button must say that the season is opening, and train nobody. */
export async function pressDuring({ db, supabase, stats }) {
  while (!stats.phases.length && !stats.ended) await new Promise((resolve) => setTimeout(resolve, 200));
  const answers = await pressTeams(db, supabase, 3);
  result('K22', answers.filter(({ status, body }) => status !== 409 || body?.error !== 'season_opening').length);
}

const outcome = (db) => db.query(`SELECT md5(string_agg(x, '|' ORDER BY x)) AS print FROM (
  SELECT (to_jsonb(c) - 'updated_at')::text AS x FROM rider_condition c UNION ALL SELECT (to_jsonb(a) - 'generated_at')::text FROM rider_derived_abilities a
  UNION ALL SELECT rider_id::text || game_day FROM training_rider_ticks WHERE tick_date = DATE '${DAY}') rows`).then(([{ print }]) => print);

if (process.argv[1]?.endsWith('train.mjs')) {
  await run(async () => {
    const part = argument('part');
    const [db, supabase] = [await openDatabase(), await openGame()];
    if (part === 'supported') {
      if (!(await db.has('public.training_cutover_state'))) throw new Error('#9704 is not in the code under test');
      return;
    }
    if (part === 'before' || part === 'after') {
      const offset = part === 'before' ? 0 : 6;
      const answers = await pressTeams(db, supabase, offset);
      result(part === 'before' ? 'K20' : 'K23', answers.filter(({ status }) => status !== 200).length);
      // A second press must not train anybody again.
      const once = await outcome(db);
      await pressTeams(db, supabase, offset);
      result(part === 'before' ? 'K21' : 'K24', await outcome(db) === once ? 0 : 1);
      // The cutover resets the riders as they are now, not as they were before the presses (K02-K04).
      if (part === 'before') await db.query('BEGIN; TRUNCATE rehearsal.rider_condition_before; INSERT INTO rehearsal.rider_condition_before SELECT * FROM public.rider_condition; COMMIT');
      return;
    }
    if (part !== 'night') throw new Error('part');
    const { runTrainingDayCloseSweep } = await import('/app/backend/lib/trainingDayCloseTrigger.js');
    const managers = `(SELECT t.id FROM teams t WHERE NOT t.is_ai AND NOT COALESCE(t.is_bank, false) AND NOT COALESCE(t.is_frozen, false)
      AND NOT COALESCE(t.is_test_account, false) AND t.parked_at IS NULL AND EXISTS (SELECT 1 FROM rehearsal.riders_before r WHERE r.team_id = t.id AND NOT r.is_retired))`;
    const open = () => db.count(`SELECT count(*) FROM ${managers} m WHERE NOT EXISTS
      (SELECT 1 FROM training_date_work w WHERE w.team_id = m.id AND w.season_id = '${S6}' AND w.tick_date = DATE '${DAY}' AND w.status = 'complete')`);
    // Production asks every five minutes. Thirty times here is two and a half hours of the night.
    let left = await open();
    for (let round = 0; left > 0 && round < 30; round += 1) { console.log('sweep', left, await runTrainingDayCloseSweep({ supabase, now: new Date() })); left = await open(); }
    result('K25', left);
    result('K26', await db.count(`SELECT count(*) FROM training_rider_ticks WHERE season_id = '${S7}' AND tick_date <= DATE '${DAY}'`));
    // If nobody trained, the comparisons below and in digest.mjs would be green without a proof.
    result('K28', await db.count(`SELECT (count(*) = 0)::int FROM training_rider_ticks WHERE season_id = '${S6}' AND tick_date = DATE '${DAY}'`));
    // Every trained rider has the date's race days once each: no more, no fewer.
    result('K27', await db.count(`SELECT count(*) FROM (SELECT w.team_id, rider.id, cardinality(w.game_days) AS days,
        (SELECT count(*) FROM training_rider_ticks k WHERE k.rider_id = rider.id AND k.season_id = w.season_id AND k.tick_date = w.tick_date) AS trained
      FROM training_date_work w CROSS JOIN LATERAL unnest(w.expected_rider_ids) AS rider(id)
      WHERE w.season_id = '${S6}' AND w.tick_date = DATE '${DAY}' AND NOT (rider.id = ANY(COALESCE(w.quarantined_rider_ids, '{}')))) x WHERE trained <> days`));
  });
}
