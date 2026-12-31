// G8: training around the cutover (#9704). Nine managers press "Train now": three before 17:00,
// three while the season is changing, three after it has opened. Everybody else waits for the night.
//   --part=supported  is #9704 in the code under test at all?
//   --part=before | after | night | empty | waiting | late | review | save | compare
// night is 00:05 on a normal night: every start list is saved, and every team with riders is done.
// empty: the teams without riders. waiting is 00:05 in another copy, where one division has no start
// list: its teams must wait, everybody else is done. late is 02:05, after the deadline: they are trained
// too, and nobody twice. review: why each of them is left to be looked at, team by team.
// save: every rider after a night without a press. compare: the same riders after the night with presses.
// The owner has accepted (23/12) that a press before 17:00 is worked out from the form before the reset.
// So the three teams that pressed then must be different, and nobody else may be.
// cutover.mjs --press=yes does the presses during the cutover, through pressDuring below.
import { readFileSync, writeFileSync } from 'node:fs';
import { argument, openDatabase, openGame, result, run, S6, S7 } from './lib.mjs';
import { saveCondition } from './raceday.mjs';

const DAY = '2026-12-26';
const TEAMS = `SELECT t.* FROM teams t JOIN league_divisions d ON d.id = t.league_division_id
  WHERE NOT t.is_ai AND NOT COALESCE(t.is_bank, false) AND NOT COALESCE(t.is_frozen, false) AND NOT COALESCE(t.is_test_account, false) AND t.parked_at IS NULL
    AND t.id NOT IN (SELECT team_id FROM rehearsal.pressed_today)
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

// The managers who were active when the season ended. The cutover parks some of them, and takes their division:
// the night owes them the season's last date all the same.
const MANAGERS = `(SELECT t.* FROM teams t JOIN rehearsal.teams_before was ON was.id = t.id WHERE NOT t.is_ai AND NOT COALESCE(t.is_bank, false) AND NOT COALESCE(t.is_frozen, false)
  AND NOT COALESCE(t.is_test_account, false) AND was.parked_at IS NULL AND EXISTS (SELECT 1 FROM rehearsal.riders_before r WHERE r.team_id = t.id AND NOT r.is_retired))`;

const NO_LOAD = 'NOT EXISTS (SELECT 1 FROM training_race_loads l WHERE l.rider_id = r.id AND l.race_id = x.race_id AND l.stage_number = x.stage_number)';

/** One row per manager's team: what the night owes it, and what it got. rehearsal.missing_start_lists is empty on a normal night. */
export const NIGHT_TEAMS = `SELECT m.id, w.status,
    -- Riders the cutover made belong to the new season, and are not trained on the last date of the old one.
    EXISTS (SELECT 1 FROM riders r JOIN rehearsal.riders_before b ON b.id = r.id WHERE r.team_id = m.id AND NOT r.is_retired) AS has_riders,
    -- Every rider it had left by rule: the contract ran to S6 or earlier, or the rider retired.
    NOT EXISTS (SELECT 1 FROM rehearsal.riders_before b LEFT JOIN riders r ON r.id = b.id WHERE b.team_id = m.id AND NOT b.is_retired
      AND NOT COALESCE(b.contract_end_season <= 6, false) AND NOT COALESCE(r.is_retired, false)) AS all_left_by_rule,
    -- The game waits for a team when one of its riders is entered in such a race, also when the cutover moved the team to another
    -- division (the copy keeps the entries of the races that had begun), or when the assistant could still have entered one (trainingAutopickCandidates).
    -- Only a rider whose load from that stage is not on the books holds the team back (resolveTrainingDateReadiness): with it, the race has answered for him.
    EXISTS (SELECT 1 FROM rehearsal.missing_start_lists x JOIN race_entries n ON n.race_id = x.race_id JOIN riders r ON r.id = n.rider_id AND r.team_id = n.team_id
      WHERE n.team_id = m.id AND NOT r.is_retired AND ${NO_LOAD})
    OR m.assistant_autopick_enabled AND EXISTS (SELECT 1 FROM rehearsal.missing_start_lists x JOIN riders r ON r.team_id = m.id
      WHERE x.league_division_id = m.league_division_id AND NOT r.is_retired AND r.pending_team_id IS NULL AND r.squad = 'senior' AND NOT r.is_academy AND ${NO_LOAD}) AS must_wait,
    -- The game's own reason, rider by rider: only races without a start list, and nobody set aside for another reason.
    EXISTS (SELECT 1 FROM training_condition_settlements s CROSS JOIN LATERAL jsonb_array_elements(s.missing_evidence) e
      WHERE s.team_id = m.id AND s.season_id = '${S6}' AND s.tick_date = DATE '${DAY}')
    AND NOT EXISTS (SELECT 1 FROM training_condition_settlements s CROSS JOIN LATERAL jsonb_array_elements(s.missing_evidence) e
      WHERE s.team_id = m.id AND s.season_id = '${S6}' AND s.tick_date = DATE '${DAY}'
        AND NOT EXISTS (SELECT 1 FROM rehearsal.missing_start_lists x WHERE x.race_id::text = e->>'raceId' AND x.stage_number::text = e->>'stageNumber'
          AND (x.league_division_id = m.league_division_id OR EXISTS (SELECT 1 FROM race_entries n WHERE n.race_id = x.race_id AND n.team_id = m.id AND n.rider_id = s.rider_id))))
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(w.quarantine_evidence, '[]'::jsonb)) q WHERE q->>'kind' IS DISTINCT FROM 'departed') AS only_that_reason
  FROM ${MANAGERS} m LEFT JOIN training_date_work w ON w.team_id = m.id AND w.season_id = '${S6}' AND w.tick_date = DATE '${DAY}'`;

/** Riders on a manager's team, there before the cutover, whom the date forgot: in no team's list for it, or set aside. $1: teams that must still wait. */
export const FORGOTTEN = `SELECT count(*) FROM riders r JOIN rehearsal.riders_before b ON b.id = r.id JOIN ${MANAGERS} m ON m.id = r.team_id
  WHERE NOT r.is_retired AND NOT EXISTS (SELECT 1 FROM training_date_work w WHERE w.season_id = '${S6}' AND w.tick_date = DATE '${DAY}'
    AND r.id = ANY(w.expected_rider_ids) AND (w.team_id = ANY($1::uuid[]) OR NOT (r.id = ANY(COALESCE(w.quarantined_rider_ids, '{}')))))`;

/** The teams that did not get what the part demands. No team is left out: each has one demand in each part. */
export const NIGHT_DEMANDS = {
  night: (team) => !team.has_riders || team.status === 'complete',
  // No riders is only right when the contract rule took them all, and no training may be left open for the team.
  empty: (team) => team.has_riders || (team.all_left_by_rule && (team.status === null || team.status === 'complete')),
  waiting: (team) => !team.has_riders || (team.must_wait ? ['pending', 'partial'].includes(team.status) : team.status === 'complete'),
  late: (team) => !team.has_riders || (team.must_wait ? ['complete', 'needs_reconciliation'].includes(team.status) : team.status === 'complete'),
  // Exactly the teams that waited are to be looked at, and for that reason alone.
  review: (team) => !team.has_riders || (team.must_wait ? team.status === 'needs_reconciliation' && team.only_that_reason : team.status !== 'needs_reconciliation'),
};

/** What training left on each rider who was there before the cutover: M20 abilities, M21 form and injuries, M22 the day's marks. */
export const TRAINED = { M20: ['rider_derived_abilities', 'true'], M21: ['rider_condition', 'true'], M22: ['rider_training_scores', `tick_date = DATE '${DAY}'`] };
export const trainedRiders = ([table, where]) => `SELECT b.id::text, b.team_id, EXISTS (SELECT 1 FROM riders r WHERE r.id = b.id AND r.team_id = b.team_id AND NOT r.is_retired)
    -- An injured rider has no marks, and the reset may change that between the press and the night.
    AND NOT EXISTS (SELECT 1 FROM rehearsal.rider_condition_before c WHERE c.rider_id = b.id AND (c.injured_until >= DATE '${DAY}' OR c.injury_race_days_left > 0)) AS both_times,
    -- The game's own receipts: the manager's rule "rest above this fatigue" applied on every race day of the date.
    COALESCE((SELECT bool_and(k.team_id = b.team_id AND COALESCE(k.report->'fatigue_rule'->>'fallback' = 'rest', false)) FROM training_rider_ticks k
      WHERE k.rider_id = b.id AND k.season_id = '${S6}' AND k.tick_date = DATE '${DAY}'), false) AS rested_by_rule, (SELECT md5(string_agg(x.line, '|' ORDER BY x.line)) FROM (
    SELECT (to_jsonb(t) - 'id' - ARRAY(SELECT column_name::text FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${table}' AND udt_name IN ('timestamptz', 'timestamp')))::text AS line
    FROM public.${table} t WHERE t.rider_id = b.id AND ${where}) x) AS print FROM rehearsal.riders_before b
  -- Riders made by the cutover have random ids in two cutovers: they are counted, not compared.
  UNION ALL SELECT 'new', NULL, false, false, count(*)::text FROM public.${table} t WHERE ${where} AND NOT EXISTS (SELECT 1 FROM rehearsal.riders_before b WHERE b.id = t.rider_id)`;

/**
 * Per check: riders who differ and may not. For the teams that pressed before the reset: a team without any difference,
 * a team without rows, and a healthy rider still on the team who has rows on one side only. The size of their difference is not judged.
 * One rider may lack his marks (M22) after the press: the one who rested the whole date by the manager's own fatigue rule. The night comes
 * after the reset, so there he is below the limit and trains.
 */
export function countOutsideRule(alone, pressed, early) {
  const changed = {};
  for (const check of Object.keys(TRAINED)) {
    const before = new Map(alone[check].map((rider) => [rider.id, rider.print]));
    changed[check] = pressed[check].filter(({ id, print }) => !before.has(id) || before.get(id) !== print).map((rider) => ({ ...rider, had: Boolean(before.get(rider.id)) }));
    // The same riders on both sides, and somebody trained: two empty answers are not a proof.
    if (before.size !== pressed[check].length || !alone[check].some(({ id, print }) => id !== 'new' && print)) throw new Error('compare');
  }
  // Each of the three teams has rows both times.
  const empty = (check) => early.filter((team) => [alone, pressed].some((side) => !side[check].some(({ team_id: id, print }) => id === team && print))).length;
  const same = early.filter((team) => !changed.M21.some(({ team_id: id }) => id === team)).length;
  return Object.fromEntries(Object.keys(TRAINED).map((check) => [check,
    changed[check].filter(({ team_id: id, both_times: both, rested_by_rule: rested, print, had }) =>
      !early.includes(id) || (both && Boolean(print) !== had && !(check === 'M22' && had && rested))).length + (check === 'M21' ? same : 0) + empty(check)]));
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
      // Saturday's night settles at 24:00. With the switch off the case would show another night than the real one.
      const [midnight] = await db.query("SELECT value #>> '{}' AS day FROM app_config WHERE key = 'training_midnight_from'");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(midnight?.day ?? '') || midnight.day > DAY) throw new Error('the training does not settle at midnight');
      return;
    }
    if (part === 'before' || part === 'after') {
      const offset = part === 'before' ? 0 : 6;
      if (part === 'before') await db.query(`CREATE TABLE rehearsal.pressed_early AS SELECT p.id FROM (${TEAMS}) p`.replace('$1', '0'));
      const answers = await pressTeams(db, supabase, offset);
      result(part === 'before' ? 'K20' : 'K23', answers.filter(({ status }) => status !== 200).length);
      // A second press must not train anybody again.
      const once = await outcome(db);
      await pressTeams(db, supabase, offset);
      // Nor may the first press have changed a rider of any other team.
      const others = part === 'after' ? 0 : await db.count(`SELECT count(*) FROM rider_condition c JOIN rehearsal.rider_condition_now b USING (rider_id) JOIN riders r ON r.id = c.rider_id
        WHERE (c.form, c.fatigue, c.injured_until, c.injury_race_days_left) IS DISTINCT FROM (b.form, b.fatigue, b.injured_until, b.injury_race_days_left)
          AND NOT (r.team_id = ANY($1::uuid[]))`, [(await db.query(TEAMS, [offset])).map(({ id }) => id)]);
      result(part === 'before' ? 'K21' : 'K24', (await outcome(db) === once ? 0 : 1) + others);
      // The cutover resets the riders as they are now, not as they were before the presses (K02-K04).
      if (part === 'before') await saveCondition(db);
      return;
    }
    if (part === 'save' || part === 'compare') {
      const riders = {};
      for (const [check, table] of Object.entries(TRAINED)) riders[check] = await db.query(trainedRiders(table));
      if (part === 'save') { writeFileSync('/out/trained-alone.json', JSON.stringify(riders)); return; }
      const early = (await db.query('SELECT id FROM rehearsal.pressed_early')).map(({ id }) => id);
      if (early.length !== 3) throw new Error('teams');
      for (const [check, count] of Object.entries(countOutsideRule(JSON.parse(readFileSync('/out/trained-alone.json', 'utf8')), riders, early))) result(check, count);
      return;
    }
    const demand = NIGHT_DEMANDS[part];
    if (!demand) throw new Error('part');
    await db.query('CREATE TABLE IF NOT EXISTS rehearsal.missing_start_lists (race_id uuid, stage_number int, league_division_id bigint)');
    if (part === 'waiting') {
      const lists = await db.query(`WITH gone AS (DELETE FROM race_simulation_runs x USING races r, race_stage_schedule s WHERE r.id = x.race_id AND s.race_id = x.race_id AND s.stage_number = x.stage_number
          AND r.season_id = '${S6}' AND (s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')::date = DATE '${DAY}' AND r.league_division_id = (SELECT min(m.league_division_id) FROM ${MANAGERS} m)
          RETURNING x.race_id, x.stage_number, r.league_division_id)
        INSERT INTO rehearsal.missing_start_lists SELECT * FROM gone RETURNING race_id`);
      if (!lists.length) throw new Error('no division without a start list');
    }
    const open = async () => (await db.query(NIGHT_TEAMS)).filter((team) => !demand(team));
    let left = await open();
    // Without a team that waits, the three parts about it would be green without a proof.
    if (['waiting', 'late', 'review'].includes(part) && !(await db.query(NIGHT_TEAMS)).some((team) => team.has_riders && team.must_wait)) throw new Error('no team waits');
    if (part === 'empty' || part === 'review') { console.log(part, left); result('K25', left.length); return; }
    const { runTrainingDayCloseSweep } = await import('/app/backend/lib/trainingDayCloseTrigger.js');
    const sweep = async () => { console.log('sweep', left, await runTrainingDayCloseSweep({ supabase, now: new Date() })); left = await open(); };
    // Production asks every five minutes. Thirty times here is two and a half hours of the night.
    for (let round = 0; left.length > 0 && round < 30; round += 1) await sweep();
    // Asked once more, the teams that wait still wait, and nobody is trained again (K27).
    await sweep();
    result('K25', left.length);
    result('K26', await db.count(`SELECT count(*) FROM training_rider_ticks WHERE season_id = '${S7}' AND tick_date <= DATE '${DAY}'`));
    // If nobody trained, the comparisons below and in digest.mjs would be green without a proof.
    result('K28', await db.count(`SELECT (count(*) = 0)::int FROM training_rider_ticks WHERE season_id = '${S6}' AND tick_date = DATE '${DAY}'`));
    // Every rider is on the date's list, and has its race days once each: no more, no fewer. Only the teams that must still wait have none.
    const waiting = part === 'waiting' ? (await db.query(NIGHT_TEAMS)).filter((team) => team.must_wait).map(({ id }) => id) : [];
    result('K27', await db.count(FORGOTTEN, [waiting]) + await db.count(`SELECT count(*) FROM (SELECT w.team_id, rider.id, cardinality(w.game_days) AS days,
        (SELECT count(*) FROM training_rider_ticks k WHERE k.rider_id = rider.id AND k.season_id = w.season_id AND k.tick_date = w.tick_date) AS trained
      FROM training_date_work w CROSS JOIN LATERAL unnest(w.expected_rider_ids) AS rider(id)
      WHERE w.season_id = '${S6}' AND w.tick_date = DATE '${DAY}' AND NOT (w.team_id = ANY($1::uuid[])) AND NOT (rider.id = ANY(COALESCE(w.quarantined_rider_ids, '{}')))) x WHERE trained <> days`, [waiting]));
  });
}
