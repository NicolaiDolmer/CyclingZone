// #9935: the training from the day's races is given before the cutover on the season's last date too. The races of the copy are closed by
// settle.mjs and not by the game, so the settlement is run here once, with the command made for the day the fix came out.
//   --part=settle   runs it, proves it, and saves what the controls compare with (schema rehearsal) as it is afterwards
//   --part=proof    after the night: the receipts from before the cutover are untouched, and nothing was used twice or lost
//   --part=late     a rider sold and a free rider signed after the step: the night trains both, once
// A number that would be green because there was nothing to look at is red instead.
import { MANAGER } from './controls.mjs';
import { argument, errorClass, openDatabase, openGame, result, run, S6 } from './lib.mjs';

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
const RECEIPTS = `SELECT k.rider_id, k.game_day, k.team_id, ${RECEIPT} AS print FROM training_rider_ticks k WHERE ${ON_DATE('k')} AND (k.report ->> 'race_session_7982')::boolean`;
const ASIDE = `${ON_DATE('w')} AND (w.status = 'needs_reconciliation' OR jsonb_array_length(COALESCE(w.quarantine_evidence, '[]')) > 0)`;
const SET_ASIDE = `SELECT count(*) FROM training_date_work w WHERE ${ASIDE}`;
const TOUCHED = `SELECT md5(string_agg(x, '|' ORDER BY x)) AS print FROM (SELECT (to_jsonb(c) - 'updated_at')::text AS x FROM rider_condition c
  UNION ALL SELECT (to_jsonb(a) - 'generated_at')::text FROM rider_derived_abilities a UNION ALL SELECT k.rider_id::text || k.game_day FROM training_rider_ticks k WHERE ${ON_DATE('k')}
  UNION ALL SELECT w.team_id::text || w.status || w.expected_rider_ids::text FROM training_date_work w WHERE ${ON_DATE('w')}) rows`;

/** Where a team's session can fail, in the game's own words. The log shows only the number: L11 is the first, L22 is none of them. */
export const PLACES = ['register training date', 'daily condition commit', 'depart released riders', 'training date quarantine', 'training_day_runs', 'abilities',
  'race condition ledger', 'recorded race load', 'Daily condition', 'riders load', 'condition'];
export const placeOf = (message) => `L${11 + (PLACES.findIndex((words) => String(message).includes(words)) + 12) % 12}`;

/** One number for each kind of error and one for each place, with how many sessions it stopped. */
export function reportFailures(failures, report = result, kind = errorClass) {
  const counts = new Map();
  for (const { message } of failures) for (const check of [kind(new Error(message)), placeOf(message)]) counts.set(check, (counts.get(check) ?? 0) + 1);
  for (const [check, count] of counts) report(check, count);
}

/**
 * One run of the step, with the very command that is to be run on the day, and its own refusals. The command stops with an error when a
 * team's session failed. Here the failures are counted by kind, and the rest of the case is tried: K20 is red all the same.
 */
const gameStep = async () => ({ command: (await import('/app/backend/scripts/settleFinalDateRaceSessions9935.mjs')).settleFinalDateRaceSessions,
  sessions: (await import('/app/backend/lib/trainingSettleRaceSession7982.js')).runRaceSessionSettlement });
export async function runStep(supabase, parts = null, report = result) {
  const { command, sessions } = parts ?? await gameStep();
  let summary = null;
  const started = performance.now();
  const settleAll = async (options) => { summary = await sessions(options); return summary; };
  const answer = await command({ supabase, now: new Date(), execute: true, settle: settleAll })
    .catch((error) => { if (summary?.failed > 0) return summary; throw error; });
  console.log('step', answer);
  if (answer.failed > 0) reportFailures(answer.failures, report);
  return { answer, seconds: (performance.now() - started) / 1000 };
}

export async function settle(db, supabase, step = runStep, report = result) {
  // Managers who have already pressed today on the real day: they are in the copy as they are, and never one of the nine who press in G8.
  await db.query(`CREATE TABLE rehearsal.pressed_today AS SELECT DISTINCT team_id FROM training_train_now_locks WHERE tick_date = DATE '${DAY}' AND team_id IS NOT NULL`);
  await db.query(`CREATE TABLE rehearsal.raced_today AS ${EXPECTED}`);
  // Receipts the copy already had: they are not from the step, and it may not change them.
  await db.query(`CREATE TABLE rehearsal.receipts_before AS ${RECEIPTS}`);
  const asideBefore = await db.count(SET_ASIDE);
  await db.query(`CREATE TABLE rehearsal.aside_today AS SELECT w.team_id FROM training_date_work w WHERE ${ASIDE}`);
  const expected = await db.count('SELECT count(*) FROM rehearsal.raced_today');
  const { answer, seconds } = await step(supabase);
  report('T14', 0, seconds);
  // It ran, for somebody, and for every team it found. Nothing found is red.
  report('K20', answer.ran && answer.settled > 0 && expected > 0 ? answer.failed : 1);
  await db.query(`CREATE TABLE rehearsal.early_receipts AS ${RECEIPTS}`);
  // Exactly the expected riders and race days have a receipt from it: none missing, and for a manager's rider none beyond those the copy already had.
  report('K21', await db.count(`SELECT (SELECT count(*) FROM rehearsal.raced_today x WHERE NOT EXISTS (SELECT 1 FROM rehearsal.early_receipts e WHERE e.rider_id = x.rider_id AND e.game_day = x.game_day AND e.team_id = x.team_id))
    + (SELECT count(*) FROM rehearsal.early_receipts e JOIN teams t ON t.id = e.team_id WHERE NOT t.is_ai AND NOT EXISTS (SELECT 1 FROM rehearsal.raced_today x WHERE x.rider_id = e.rider_id AND x.game_day = e.game_day)
      AND NOT EXISTS (SELECT 1 FROM rehearsal.receipts_before b WHERE b.rider_id = e.rider_id AND b.game_day = e.game_day AND b.team_id = e.team_id AND b.print = e.print))`));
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
  // Riders without a team now who raced for one: the night trains them no more. Their abilities cannot be compared with those from before
  // the cutover: the change of season itself develops and ages every rider. What the night did is in its receipts.
  const left = `rehearsal.early_receipts e JOIN riders r ON r.id = e.rider_id AND r.team_id IS NULL AND NOT r.is_retired`;
  if (await db.count(`SELECT count(*) FROM ${left}`) === 0) report('K23', 0, 0, 'skip');
  else report('K23', await db.count(`SELECT count(DISTINCT e.rider_id) FROM ${left} JOIN training_rider_ticks k ON k.rider_id = r.id AND ${ON_DATE('k')}
    JOIN season_cutover_readiness c ON c.from_season_id = k.season_id AND k.created_at >= c.opened_at`));
  // The teams that were moved to another division, and have riders who raced: each is settled. No such team is red.
  const moved = `teams t JOIN rehearsal.teams_before b ON b.id = t.id AND b.league_division_id IS DISTINCT FROM t.league_division_id JOIN (SELECT DISTINCT team_id FROM rehearsal.early_receipts) e ON e.team_id = t.id`;
  report('K24', await db.count(`SELECT count(*) FROM ${moved}`) === 0 ? 1
    : await db.count(`SELECT count(*) FROM ${moved} LEFT JOIN training_date_work w ON w.team_id = t.id AND ${ON_DATE('w')} WHERE w.status IS DISTINCT FROM 'complete'`));
}

const trainedDays = (db, rider) => db.query(`SELECT k.team_id, k.game_day FROM training_rider_ticks k WHERE ${ON_DATE('k')} AND k.rider_id = $1`, [rider]);
const fiveOnce = (rows, team) => rows.length === 5 && new Set(rows.map(({ game_day: day }) => day)).size === 5 && rows.every(({ team_id: id }) => id === team);

/**
 * A sold rider keeps his place at the seller, whose list for the date was made by the step. A free rider signed after it is on no list:
 * the night must let him in by itself, and train him on every race day of the date. Nothing is done by hand.
 */
async function gameSweep(supabase) {
  const { runTrainingDayCloseSweep } = await import('/app/backend/lib/trainingDayCloseTrigger.js');
  return () => runTrainingDayCloseSweep({ supabase, now: new Date() });
}
export async function late(db, sweepOnce, report = result, now = Date.now()) {
  const [seller, buyer] = await db.query(`SELECT w.team_id AS id FROM training_date_work w JOIN teams t ON t.id = w.team_id WHERE ${ON_DATE('w')} AND w.status IN ('pending', 'partial') AND ${MANAGER} AND t.parked_at IS NULL
    AND EXISTS (SELECT 1 FROM riders r WHERE r.team_id = t.id AND NOT r.is_retired AND r.contract_end_season > 6 AND r.id = ANY(w.expected_rider_ids)) ORDER BY 1 LIMIT 2`);
  const [sold] = await db.query(`SELECT r.id FROM riders r JOIN training_date_work w ON w.team_id = r.team_id AND ${ON_DATE('w')} WHERE r.team_id = $1 AND NOT r.is_retired AND r.contract_end_season > 6
    AND r.id = ANY(w.expected_rider_ids) AND NOT r.id = ANY(w.quarantined_rider_ids) ORDER BY r.id IN (SELECT rider_id FROM rehearsal.early_receipts) DESC, r.id LIMIT 1`, [seller.id]);
  const [free] = await db.query(`SELECT r.id FROM riders r JOIN rider_condition c ON c.rider_id = r.id JOIN rider_derived_abilities a ON a.rider_id = r.id JOIN rehearsal.riders_before b ON b.id = r.id AND b.team_id IS NULL
    WHERE r.team_id IS NULL AND NOT r.is_retired AND r.squad = 'senior' AND NOT r.is_academy AND NOT EXISTS (SELECT 1 FROM training_date_work w WHERE w.season_id = '${S6}' AND w.expected_rider_ids @> ARRAY[r.id])
      AND NOT EXISTS (SELECT 1 FROM training_race_loads l WHERE l.rider_id = r.id AND ${ON_DATE('l')}) ORDER BY r.id LIMIT 1`);
  await db.query('BEGIN; SET LOCAL session_replication_role = replica');
  for (const { id } of [sold, free]) await db.query('UPDATE riders SET team_id = $2, acquired_at = $3, contract_end_season = GREATEST(COALESCE(contract_end_season, 0), 8) WHERE id = $1', [id, buyer.id, new Date(now - 6 * 3600_000).toISOString()]);
  await db.query('COMMIT');
  const sweep = async () => { for (let round = 0; round < 4; round += 1) console.log('late sweep', await sweepOnce()); };
  await sweep();
  report('K20', fiveOnce(await trainedDays(db, sold.id), seller.id) ? 0 : 1);
  report('K21', fiveOnce(await trainedDays(db, free.id), buyer.id) ? 0 : 1);
  // Every manager's rider who was signed before midnight is on a team's list for the date, not only the one made up here.
  report('K22', await db.count(`SELECT count(*) FROM riders r JOIN rehearsal.riders_before b ON b.id = r.id JOIN teams t ON t.id = r.team_id JOIN training_date_work w ON w.team_id = t.id AND ${ON_DATE('w')}
    WHERE NOT r.is_retired AND ${MANAGER} AND r.acquired_at < TIMESTAMPTZ '2026-12-26T23:00:00Z' AND NOT EXISTS (SELECT 1 FROM training_date_work o WHERE ${ON_DATE('o')} AND r.id = ANY(o.expected_rider_ids) AND NOT r.id = ANY(o.quarantined_rider_ids))`));
  // Asked once more nobody is let in or trained again.
  const [{ print }] = await db.query(TOUCHED);
  await sweep();
  report('K24', (await db.query(TOUCHED))[0].print === print ? 0 : 1);
}

if (process.argv[1]?.endsWith('raceday.mjs')) await run(async () => {
  const [db, supabase] = [await openDatabase(), await openGame()];
  const part = argument('part');
  if (part === 'settle') await settle(db, supabase);
  else if (part === 'proof') await proof(db);
  else if (part === 'late') await late(db, await gameSweep(supabase));
  else throw new Error('part');
});
