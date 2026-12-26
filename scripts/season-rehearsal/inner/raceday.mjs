// #9935: on the season's last date the game skips the training from the day's races until the night. Here it is run once for
// every team after the last S6 stage and before 17:00, with the game's own function (runRaceSessionSettlement), as it runs
// after a stage on every other date. The only difference is that it is not told that this is the last date.
//   --part=settle   runs it, proves it, and saves what the controls compare with (schema rehearsal) as it is afterwards
//   --part=proof    after the night: the receipts from before 17:00 are untouched, and nothing was used twice or lost
//   --part=late     a rider sold and a free rider signed after the step; the night; then the free rider let in, and one more sweep
//   --part=save     form and fatigue of each rider who raced, after a night with the step
//   --part=same     the same riders after a night without the step
// A number that would be green because there was nothing to look at is red instead.
import { readFileSync, writeFileSync } from 'node:fs';
import { MANAGER } from './controls.mjs';
import { argument, openDatabase, openGame, result, run, S6 } from './lib.mjs';

const DAY = '2026-12-26';
const ON_DATE = (row) => `${row}.season_id = '${S6}' AND ${row}.tick_date = DATE '${DAY}'`;
const BEFORE = ['teams', 'riders', 'rider_condition', 'rider_derived_abilities', 'league_divisions', 'transfer_listings', 'training_plans'];

// A rider who has pressed "Train now" while his date is still open shows a provisional form and fatigue. The cutover takes him back to the
// start of the date before it resets him (season_cutover_training_handoff), so that is what the resets are compared with.
const REBASED = `UPDATE rehearsal.rider_condition_before c SET form = (o.opening ->> 'form')::smallint, fatigue = (o.opening ->> 'fatigue')::smallint
  FROM (SELECT DISTINCT ON (m.rider_id) m.rider_id, w.opening_conditions -> (m.rider_id::text) AS opening
    FROM training_date_work w CROSS JOIN LATERAL unnest(w.expected_rider_ids) AS m(rider_id)
    JOIN training_train_now_locks p ON p.rider_id = m.rider_id AND p.tick_date = w.tick_date AND p.instant_at IS NOT NULL
    WHERE w.season_id = '${S6}' AND w.status IN ('pending', 'partial') AND NOT m.rider_id = ANY(w.quarantined_rider_ids) AND w.opening_conditions ? (m.rider_id::text)
      AND NOT EXISTS (SELECT 1 FROM training_condition_settlements s WHERE s.rider_id = m.rider_id AND s.tick_date >= w.tick_date)
    ORDER BY m.rider_id, w.tick_date) o WHERE o.rider_id = c.rider_id`;

/** What the resets start from, and the same riders exactly as they are now. */
export async function saveCondition(db) {
  await db.query(`DROP TABLE IF EXISTS rehearsal.rider_condition_before, rehearsal.rider_condition_now;
    CREATE TABLE rehearsal.rider_condition_before AS TABLE public.rider_condition; CREATE TABLE rehearsal.rider_condition_now AS TABLE public.rider_condition`);
  await db.query(REBASED);
}

/** The state right before the cutover, for every control that compares with it. */
export async function saveBefore(db) {
  for (const table of BEFORE.filter((name) => name !== 'rider_condition')) await db.query(`DROP TABLE IF EXISTS rehearsal.${table}_before; CREATE TABLE rehearsal.${table}_before AS TABLE public.${table}`);
  await saveCondition(db);
  for (const table of ['finance_transactions', 'notifications']) {
    const name = `rehearsal.${table === 'notifications' ? table : 'finance'}_before`;
    await db.query(`DROP TABLE IF EXISTS ${name}; CREATE TABLE ${name} AS SELECT id FROM public.${table}; ALTER TABLE ${name} ADD PRIMARY KEY (id)`);
  }
  await db.query('VACUUM ANALYZE');
}

/** Found without the game's own planner: every manager's rider with a load from a stage of the date, and no receipt for that race day yet. */
export const EXPECTED = `SELECT DISTINCT l.rider_id, l.game_day, t.id AS team_id FROM training_race_loads l JOIN riders r ON r.id = l.rider_id AND NOT r.is_retired
  LEFT JOIN training_date_work held ON held.season_id = l.season_id AND held.tick_date = l.tick_date AND l.rider_id = ANY(held.expected_rider_ids) AND NOT l.rider_id = ANY(held.quarantined_rider_ids)
  JOIN teams t ON t.id = COALESCE(held.team_id, r.team_id)
  WHERE ${ON_DATE('l')} AND ${MANAGER} AND t.parked_at IS NULL AND (t.league_division_id IS NOT NULL OR held.team_id IS NOT NULL) AND COALESCE(held.status, 'pending') IN ('pending', 'partial')
    -- A registered team trains the riders on its own list for the date, and no others.
    AND (held.team_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM training_date_work own WHERE own.season_id = l.season_id AND own.tick_date = l.tick_date AND own.team_id = r.team_id))
    AND NOT EXISTS (SELECT 1 FROM training_rider_ticks k WHERE k.rider_id = l.rider_id AND k.season_id = l.season_id AND k.game_day = l.game_day)`;

const RECEIPT = `md5(jsonb_build_object('team', k.team_id, 'race', k.report -> 'race_session_7982', 'score', k.report -> 'score', 'gains', k.report -> 'gains')::text)`;
const ASIDE = `${ON_DATE('w')} AND (w.status = 'needs_reconciliation' OR jsonb_array_length(COALESCE(w.quarantine_evidence, '[]')) > 0)`;
const SET_ASIDE = `SELECT count(*) FROM training_date_work w WHERE ${ASIDE}`;
const TOUCHED = `SELECT md5(string_agg(x, '|' ORDER BY x)) AS print FROM (SELECT (to_jsonb(c) - 'updated_at')::text AS x FROM rider_condition c
  UNION ALL SELECT (to_jsonb(a) - 'generated_at')::text FROM rider_derived_abilities a UNION ALL SELECT k.rider_id::text || k.game_day FROM training_rider_ticks k WHERE ${ON_DATE('k')}
  UNION ALL SELECT w.team_id::text || w.status || w.expected_rider_ids::text FROM training_date_work w WHERE ${ON_DATE('w')}) rows`;

/** One run of the step, as it is to be run on the day. */
async function runStep(supabase) {
  const { runRaceSessionSettlement } = await import('/app/backend/lib/trainingSettleRaceSession7982.js');
  const { loadDayCloseSpans } = await import('/app/backend/lib/trainingDayCloseTrigger.js');
  const started = performance.now();
  const answer = await runRaceSessionSettlement({ supabase, now: new Date(), loadDaySpans: loadDayCloseSpans, loadFinalDate: async () => null });
  console.log('step', answer);
  return { answer, seconds: (performance.now() - started) / 1000 };
}

export async function settle(db, supabase, step = runStep, report = result) {
  // Managers who have already pressed today on the real day: they are in the copy as they are, and never one of the nine who press in G8.
  await db.query(`CREATE TABLE rehearsal.pressed_today AS SELECT DISTINCT team_id FROM training_train_now_locks WHERE tick_date = DATE '${DAY}' AND team_id IS NOT NULL`);
  await db.query(`CREATE TABLE rehearsal.raced_today AS ${EXPECTED}`);
  const asideBefore = await db.count(SET_ASIDE);
  await db.query(`CREATE TABLE rehearsal.aside_today AS SELECT w.team_id FROM training_date_work w WHERE ${ASIDE}`);
  const expected = await db.count('SELECT count(*) FROM rehearsal.raced_today');
  const { answer, seconds } = await step(supabase);
  report('T14', 0, seconds);
  // It ran, for somebody, and for every team it found. Nothing found is red.
  report('K20', answer.ran && answer.settled > 0 && expected > 0 ? answer.failed : 1);
  await db.query(`CREATE TABLE rehearsal.early_receipts AS SELECT k.rider_id, k.game_day, k.team_id, ${RECEIPT} AS print FROM training_rider_ticks k WHERE ${ON_DATE('k')} AND (k.report ->> 'race_session_7982')::boolean`);
  // Exactly the expected riders and race days have a receipt from it: none missing, and for a manager's rider none beyond.
  report('K21', await db.count(`SELECT (SELECT count(*) FROM rehearsal.raced_today x WHERE NOT EXISTS (SELECT 1 FROM rehearsal.early_receipts e WHERE e.rider_id = x.rider_id AND e.game_day = x.game_day AND e.team_id = x.team_id))
    + (SELECT count(*) FROM rehearsal.early_receipts e JOIN teams t ON t.id = e.team_id WHERE NOT t.is_ai AND NOT EXISTS (SELECT 1 FROM rehearsal.raced_today x WHERE x.rider_id = e.rider_id AND x.game_day = e.game_day))`));
  report('K22', Math.max(0, await db.count(SET_ASIDE) - asideBefore));
  // Asked again it finds nothing and changes nothing: it can be stopped and run once more.
  const [{ print }] = await db.query(TOUCHED);
  const again = await step(supabase);
  report('K24', (await db.query(TOUCHED))[0].print === print && again.answer.settled === 0 && again.answer.failed === 0 ? 0 : 1);
  await saveBefore(db);
}

export async function proof(db, report = result) {
  const early = await db.count('SELECT count(*) FROM rehearsal.early_receipts');
  // Also for riders who were released or retired by the cutover: what the race gave them is still there.
  report('K20', early === 0 ? 1 : await db.count(`SELECT count(*) FROM rehearsal.early_receipts e LEFT JOIN training_rider_ticks k ON ${ON_DATE('k')} AND k.rider_id = e.rider_id AND k.game_day = e.game_day
    WHERE k.rider_id IS NULL OR ${RECEIPT} IS DISTINCT FROM e.print`));
  // Every load of a rider whose date is closed is used, his date is closed once, and somebody was closed.
  report('K21', await db.count(`SELECT (SELECT count(*) FROM training_race_loads l JOIN training_condition_settlements s ON s.rider_id = l.rider_id AND ${ON_DATE('s')} WHERE ${ON_DATE('l')} AND l.consumed_at IS NULL)
    + (SELECT count(*) FROM (SELECT 1 FROM training_condition_settlements s WHERE ${ON_DATE('s')} GROUP BY s.rider_id HAVING count(*) > 1) x)
    + (SELECT (count(*) = 0)::int FROM rehearsal.early_receipts e JOIN training_condition_settlements s ON s.rider_id = e.rider_id AND ${ON_DATE('s')})`));
  report('K22', await db.count(`SELECT count(*) FROM training_date_work w JOIN teams t ON t.id = w.team_id WHERE ${ON_DATE('w')} AND ${MANAGER} AND w.team_id NOT IN (SELECT team_id FROM rehearsal.aside_today)
    AND (w.status = 'needs_reconciliation' OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(w.quarantine_evidence, '[]')) q WHERE q ->> 'kind' IS DISTINCT FROM 'departed'))`));
  // Riders without a team now who raced for one: their abilities are what they were right after the step.
  const left = `rehearsal.early_receipts e JOIN riders r ON r.id = e.rider_id AND r.team_id IS NULL AND NOT r.is_retired`;
  if (await db.count(`SELECT count(*) FROM ${left}`) === 0) report('K23', 0, 0, 'skip');
  else report('K23', await db.count(`SELECT count(DISTINCT e.rider_id) FROM ${left} JOIN rehearsal.rider_derived_abilities_before b ON b.rider_id = r.id LEFT JOIN rider_derived_abilities a ON a.rider_id = r.id
    WHERE (to_jsonb(a) - 'generated_at' - 'updated_at') IS DISTINCT FROM (to_jsonb(b) - 'generated_at' - 'updated_at')`));
  // The teams that were moved to another division, and have riders who raced: each is settled. No such team is red.
  const moved = `teams t JOIN rehearsal.teams_before b ON b.id = t.id AND b.league_division_id IS DISTINCT FROM t.league_division_id JOIN (SELECT DISTINCT team_id FROM rehearsal.early_receipts) e ON e.team_id = t.id`;
  report('K24', await db.count(`SELECT count(*) FROM ${moved}`) === 0 ? 1
    : await db.count(`SELECT count(*) FROM ${moved} LEFT JOIN training_date_work w ON w.team_id = t.id AND ${ON_DATE('w')} WHERE w.status IS DISTINCT FROM 'complete'`));
}

const trainedDays = (db, rider) => db.query(`SELECT k.team_id, k.game_day FROM training_rider_ticks k WHERE ${ON_DATE('k')} AND k.rider_id = $1`, [rider]);
const fiveOnce = (rows, team) => rows.length === 5 && new Set(rows.map(({ game_day: day }) => day)).size === 5 && rows.every(({ team_id: id }) => id === team);

/**
 * The game does not let a rider into the season's last date once his new team is registered for it (trainingDateClose.js, "!final"), and
 * the step registers every team that raced. A sold rider keeps his place at the seller. A free rider has none: first the hole is shown,
 * then the game's own admission (admitLateTrainingDateRiders) is used by hand, after midnight and before 02:00.
 */
async function gameParts(supabase) {
  const { admitLateTrainingDateRiders } = await import('/app/backend/lib/trainingDateClose.js');
  const { runTrainingDayCloseSweep } = await import('/app/backend/lib/trainingDayCloseTrigger.js');
  return { admit: (options) => admitLateTrainingDateRiders({ supabase, ...options }), sweep: () => runTrainingDayCloseSweep({ supabase, now: new Date() }) };
}
export async function late(db, { admit, sweep: sweepOnce }, report = result) {
  const [seller, buyer] = await db.query(`SELECT w.team_id AS id FROM training_date_work w JOIN teams t ON t.id = w.team_id WHERE ${ON_DATE('w')} AND w.status IN ('pending', 'partial') AND ${MANAGER} AND t.parked_at IS NULL
    AND EXISTS (SELECT 1 FROM riders r WHERE r.team_id = t.id AND NOT r.is_retired AND r.contract_end_season > 6 AND r.id = ANY(w.expected_rider_ids)) ORDER BY 1 LIMIT 2`);
  const [sold] = await db.query(`SELECT r.id FROM riders r JOIN training_date_work w ON w.team_id = r.team_id AND ${ON_DATE('w')} WHERE r.team_id = $1 AND NOT r.is_retired AND r.contract_end_season > 6
    AND r.id = ANY(w.expected_rider_ids) AND NOT r.id = ANY(w.quarantined_rider_ids) ORDER BY r.id IN (SELECT rider_id FROM rehearsal.early_receipts) DESC, r.id LIMIT 1`, [seller.id]);
  const [free] = await db.query(`SELECT r.id FROM riders r JOIN rider_condition c ON c.rider_id = r.id JOIN rider_derived_abilities a ON a.rider_id = r.id JOIN rehearsal.riders_before b ON b.id = r.id AND b.team_id IS NULL
    WHERE r.team_id IS NULL AND NOT r.is_retired AND r.squad = 'senior' AND NOT r.is_academy AND NOT EXISTS (SELECT 1 FROM training_date_work w WHERE w.season_id = '${S6}' AND w.expected_rider_ids @> ARRAY[r.id])
      AND NOT EXISTS (SELECT 1 FROM training_race_loads l WHERE l.rider_id = r.id AND ${ON_DATE('l')}) ORDER BY r.id LIMIT 1`);
  await db.query('BEGIN; SET LOCAL session_replication_role = replica');
  for (const { id } of [sold, free]) await db.query('UPDATE riders SET team_id = $2, acquired_at = $3, contract_end_season = GREATEST(COALESCE(contract_end_season, 0), 8) WHERE id = $1', [id, buyer.id, new Date(Date.now() - 6 * 3600_000).toISOString()]);
  await db.query('COMMIT');
  const sweep = async () => { for (let round = 0; round < 4; round += 1) console.log('late sweep', await sweepOnce()); };
  await sweep();
  // For information: 0 is no hole (he was trained), 1 is the hole.
  const alone = await trainedDays(db, free.id);
  report('K22', alone.length ? 0 : 1, 0, 'skip');
  report('K20', fiveOnce(await trainedDays(db, sold.id), seller.id) ? 0 : 1);

  const others = TOUCHED.replace('FROM rider_condition c', `FROM rider_condition c WHERE c.rider_id <> '${free.id}'`).replace('FROM rider_derived_abilities a', `FROM rider_derived_abilities a WHERE a.rider_id <> '${free.id}'`)
    .replace(ON_DATE('k'), `${ON_DATE('k')} AND k.rider_id <> '${free.id}'`).replace(ON_DATE('w'), `${ON_DATE('w')} AND w.team_id <> '${buyer.id}'`);
  const [{ print }] = await db.query(others);
  // Every manager's rider who is on no team's list for the date, not only the one made up here. The function itself refuses anyone it should.
  const waiting = await db.query(`SELECT t.id, array_agg(r.id ORDER BY r.id) AS riders FROM riders r JOIN rehearsal.riders_before b ON b.id = r.id JOIN teams t ON t.id = r.team_id JOIN training_date_work w ON w.team_id = t.id AND ${ON_DATE('w')}
    WHERE NOT r.is_retired AND ${MANAGER} AND r.acquired_at < TIMESTAMPTZ '2026-12-26T23:00:00Z' AND NOT EXISTS (SELECT 1 FROM training_date_work o WHERE ${ON_DATE('o')} AND r.id = ANY(o.expected_rider_ids) AND NOT r.id = ANY(o.quarantined_rider_ids)) GROUP BY t.id`);
  for (const { id, riders } of waiting) console.log('let in', await admit({ teamId: id, seasonId: S6, tickDate: DAY, riderIds: riders, now: new Date() }));
  await sweep();
  report('K21', fiveOnce(await trainedDays(db, free.id), buyer.id) && fiveOnce(await trainedDays(db, sold.id), seller.id) ? 0 : 1);
  const [{ print: after }] = await db.query(others);
  // Nobody else was trained by it. Red also when others were waiting to be let in: then they are the hole, and not made up.
  report('K24', (after === print ? 0 : 1) + waiting.filter(({ riders }) => riders.some((id) => id !== free.id)).length);
}

/** How many in a hundred of those who raced differ, rounded up: the log must not say how many riders there are. */
export const inHundred = (riders, saved, key) => Math.ceil(100 * riders.filter((rider) => saved[rider.rider_id]?.[key] !== rider[key]).length / riders.length);

if (process.argv[1]?.endsWith('raceday.mjs')) await run(async () => {
  const [db, supabase] = [await openDatabase(), await openGame()];
  const part = argument('part');
  if (part === 'settle') await settle(db, supabase);
  else if (part === 'proof') await proof(db);
  else if (part === 'late') await late(db, await gameParts(supabase));
  else if (part === 'save' || part === 'same') {
    const riders = await db.query(`SELECT c.rider_id, c.form, c.fatigue FROM rider_condition c JOIN riders r ON r.id = c.rider_id AND r.team_id IS NOT NULL
      ${part === 'save' ? 'WHERE c.rider_id IN (SELECT rider_id FROM rehearsal.early_receipts)' : ''}`);
    if (!riders.length) throw new Error('nobody raced');
    if (part === 'save') { writeFileSync('/out/with-step.json', JSON.stringify(riders)); return; }
    const without = Object.fromEntries(riders.map((rider) => [rider.rider_id, rider]));
    const saved = JSON.parse(readFileSync('/out/with-step.json', 'utf8'));
    // For information, in hundredths: a load used twice or lost would move the fatigue of nearly everybody who raced.
    result('M21', inHundred(saved, without, 'fatigue'), 0, 'skip');
    result('M22', inHundred(saved, without, 'form'), 0, 'skip');
  } else throw new Error('part');
});
