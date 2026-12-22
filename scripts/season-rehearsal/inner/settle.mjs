// Brings the copy from today to Saturday 26/12 at 16:30: every S6 race is run, the market is
// closed and training is settled, as the plan for the day says it will be. Race results and
// prizes that have not happened yet are not invented, so the standings are today's, and nobody
// is entered in a race without results: training would wait for that result for ever.
// It also saves what the controls compare with (schema rehearsal).
import { openDatabase, result, run, S6 } from './lib.mjs';

const SETTLE = `
  DELETE FROM race_entries e USING races r WHERE r.id = e.race_id AND r.season_id = '${S6}' AND r.status <> 'completed'
    AND NOT EXISTS (SELECT 1 FROM race_results x WHERE x.race_id = r.id);
  UPDATE races SET status = 'completed', stages_completed = COALESCE(stages, 1), finalize_state = NULL, finalize_updated_at = NULL
    WHERE season_id = '${S6}' AND status <> 'completed';
  UPDATE races SET prize_paid_at = now() WHERE season_id = '${S6}' AND prize_paid_at IS NULL AND COALESCE(squad, 'senior') = 'senior';
  UPDATE auctions SET status = 'cancelled', actual_end = COALESCE(actual_end, now()) WHERE status IN ('active', 'extended');
  UPDATE riders SET pending_team_id = NULL WHERE pending_team_id IS NOT NULL;
  UPDATE sale_escrows SET status = 'released', settled_at = now() WHERE status = 'held';
  UPDATE pending_rider_releases SET status = 'cancelled_by_system', executed_at = now() WHERE status = 'pending';
  INSERT INTO app_config (key, value) VALUES ('season_cutover_enabled', '"on"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
`;

// Each team's last settled date is the pattern for the dates that are left (5 race days a date).
const TRAINING = `
  WITH last AS (
    SELECT max(tick_date) AS day FROM (SELECT tick_date FROM training_date_work WHERE season_id = '${S6}' AND tick_date <= DATE '2026-12-25'
      GROUP BY 1 HAVING count(*) FILTER (WHERE status = 'complete') > 0.95 * count(*)) settled
  ), pattern AS (
    SELECT w.* FROM training_date_work w JOIN last ON w.tick_date = last.day WHERE w.season_id = '${S6}' AND w.status = 'complete'
  )
  INSERT INTO training_date_work (team_id, season_id, tick_date, game_days, expected_rider_ids, deadline_at, status, opening_conditions)
  SELECT p.team_id, p.season_id, d.day::date, ARRAY(SELECT g + 5 * (d.day::date - p.tick_date) FROM unnest(p.game_days) g),
    p.expected_rider_ids, p.deadline_at + (d.day::date - p.tick_date) * interval '1 day', 'complete', p.opening_conditions
  FROM pattern p CROSS JOIN LATERAL generate_series(p.tick_date + 1, $1::date, interval '1 day') AS d(day)
  ON CONFLICT (team_id, season_id, tick_date) DO UPDATE SET status = 'complete', game_days = EXCLUDED.game_days, expected_rider_ids = EXCLUDED.expected_rider_ids`;

const BEFORE = ['teams', 'riders', 'rider_condition', 'rider_derived_abilities', 'league_divisions', 'transfer_listings', 'training_plans'];

await run(async () => {
  const db = await openDatabase();
  // With #9720 the final date stays open, as it will on the day; without it the cutover needs it closed.
  const apart = await db.has('public.training_cutover_state');
  await db.query('BEGIN');
  await db.query('SET LOCAL session_replication_role = replica');
  await db.query(SETTLE);
  await db.query(TRAINING, [apart ? '2026-12-25' : '2026-12-26']);
  await db.query(`UPDATE training_date_work SET status = 'complete' WHERE season_id = '${S6}' AND status <> 'complete' AND tick_date <= $1::date`,
    [apart ? '2026-12-25' : '2026-12-26']);
  await db.query('COMMIT');

  for (const table of BEFORE) await db.query(`CREATE TABLE rehearsal.${table}_before AS TABLE public.${table}`);
  await db.query(`CREATE TABLE rehearsal.finance_before AS SELECT id FROM public.finance_transactions;
    ALTER TABLE rehearsal.finance_before ADD PRIMARY KEY (id);
    CREATE TABLE rehearsal.notifications_before AS SELECT id FROM public.notifications;
    ALTER TABLE rehearsal.notifications_before ADD PRIMARY KEY (id)`);
  await db.query('VACUUM ANALYZE');
  result('K10', await db.count(`SELECT count(*) FROM races WHERE season_id = '${S6}' AND status <> 'completed'`));
  result('K11', await db.count(`SELECT (count(DISTINCT tick_date) FILTER (WHERE tick_date BETWEEN DATE '2026-12-22' AND DATE '2026-12-25') <> 4)::int
    + count(*) FILTER (WHERE status <> 'complete' AND tick_date < DATE '2026-12-26') FROM training_date_work WHERE season_id = '${S6}'`));
});
