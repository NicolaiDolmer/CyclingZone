// G8: training around the cutover (#9704). Nine managers press "Train now": three before 17:00,
// three while the season is changing, three after it has opened. Everybody else waits for the night.
//   --part=supported  is #9704 in the code under test at all?
//   --part=before | after | night | late
// night is 00:05. One division has no start list for the day: its managers must wait, everybody else
// is trained. late is 02:05, after the deadline: now they are trained too, and nobody twice.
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
      // Nor may the first press have changed a rider of any other team.
      const others = part === 'after' ? 0 : await db.count(`SELECT count(*) FROM rider_condition c JOIN rehearsal.rider_condition_before b USING (rider_id) JOIN riders r ON r.id = c.rider_id
        WHERE (c.form, c.fatigue, c.injured_until, c.injury_race_days_left) IS DISTINCT FROM (b.form, b.fatigue, b.injured_until, b.injury_race_days_left)
          AND NOT (r.team_id = ANY($1::uuid[]))`, [(await db.query(TEAMS, [offset])).map(({ id }) => id)]);
      result(part === 'before' ? 'K21' : 'K24', (await outcome(db) === once ? 0 : 1) + others);
      // The cutover resets the riders as they are now, not as they were before the presses (K02-K04).
      if (part === 'before') await db.query('BEGIN; TRUNCATE rehearsal.rider_condition_before; INSERT INTO rehearsal.rider_condition_before SELECT * FROM public.rider_condition; COMMIT');
      return;
    }
    if (part !== 'night' && part !== 'late') throw new Error('part');
    const { runTrainingDayCloseSweep } = await import('/app/backend/lib/trainingDayCloseTrigger.js');
    const managers = `(SELECT t.id FROM teams t WHERE NOT t.is_ai AND NOT COALESCE(t.is_bank, false) AND NOT COALESCE(t.is_frozen, false)
      AND NOT COALESCE(t.is_test_account, false) AND t.parked_at IS NULL AND EXISTS (SELECT 1 FROM rehearsal.riders_before r WHERE r.team_id = t.id AND NOT r.is_retired))`;
    // Teams that must still wait: none late in the night, before that the division without a start list.
    let waiting = 0;
    if (part === 'night') {
      // Not a division with a team that presses the button, so both nights are the same for it.
      const [{ id }] = await db.query(`SELECT min(t.league_division_id) AS id FROM teams t WHERE t.id IN ${managers} AND t.league_division_id NOT IN (SELECT p.league_division_id FROM teams p
        WHERE p.league_division_id IS NOT NULL AND (p.id IN (SELECT b.id FROM (${TEAMS.replace('FROM teams t', 'FROM rehearsal.teams_before t').replace('LIMIT 3 OFFSET $1', 'LIMIT 9')}) b)
          OR p.id IN (SELECT n.id FROM (${TEAMS.replace('LIMIT 3 OFFSET $1', 'LIMIT 9')}) n)))`);
      const gone = id === null ? [] : await db.query(`DELETE FROM race_simulation_runs x USING races r, race_stage_schedule s WHERE r.id = x.race_id AND s.race_id = x.race_id AND s.stage_number = x.stage_number
        AND r.season_id = '${S6}' AND r.league_division_id = $1 AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date = DATE '${DAY}' RETURNING x.id`, [id]);
      if (!gone.length) throw new Error('no division without a start list');
      await db.query('CREATE TABLE IF NOT EXISTS rehearsal.late_teams (id uuid PRIMARY KEY)');
      await db.query(`INSERT INTO rehearsal.late_teams SELECT t.id FROM teams t WHERE t.id IN ${managers} AND t.league_division_id = $1`, [id]);
      waiting = await db.count('SELECT count(*) FROM rehearsal.late_teams');
    }
    const late = part === 'night' ? 'SELECT id FROM rehearsal.late_teams' : 'SELECT NULL::uuid WHERE false';
    const open = () => db.count(`SELECT count(*) FILTER (WHERE NOT done AND NOT late) + count(*) FILTER (WHERE done AND late) FROM (SELECT m.id IN (${late}) AS late, EXISTS
      (SELECT 1 FROM training_date_work w WHERE w.team_id = m.id AND w.season_id = '${S6}' AND w.tick_date = DATE '${DAY}' AND w.status = 'complete') AS done FROM ${managers} m) x`);
    console.log('teams that wait', waiting);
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
      WHERE w.season_id = '${S6}' AND w.tick_date = DATE '${DAY}' AND w.team_id NOT IN (${late}) AND NOT (rider.id = ANY(COALESCE(w.quarantined_rider_ids, '{}')))) x WHERE trained <> days`));
  });
}
