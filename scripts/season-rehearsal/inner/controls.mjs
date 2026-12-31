// The control queries for a finished cutover. Each answers with one number: how many breaches.
// Source: the plan for 26/12, section 6 (A-K). docs/SEASON_CUTOVER_REHEARSAL.md says what each means.
import { S6, S7 } from './lib.mjs';

export const MANAGER = `NOT t.is_ai AND NOT COALESCE(t.is_bank, false) AND NOT COALESCE(t.is_frozen, false) AND NOT COALESCE(t.is_test_account, false)`;
const LOCAL_DAY = `(s.scheduled_at AT TIME ZONE 'Europe/Copenhagen')`;
const NEW_FINANCE = `(SELECT f.* FROM finance_transactions f WHERE NOT EXISTS (SELECT 1 FROM rehearsal.finance_before b WHERE b.id = f.id))`;

export const CONTROLS = Object.freeze({
  // The cutover itself
  A02: `SELECT 2 - count(*) FROM seasons WHERE (id = '${S6}' AND status = 'completed') OR (id = '${S7}' AND status = 'active' AND start_date = DATE '2026-12-27')`,
  A03: `SELECT 11 - COALESCE(max(num_nonnulls(standings_completed_at, movement_completed_at, season_end_completed_at, sponsor_objectives_completed_at,
      fatigue_reset_at, injury_reset_at, form_reset_at, plans_carried_at, start_completed_at, opened_at, finalization_completed_at)), 0)
      + COALESCE(max(num_nonnulls(worker_token, worker_expires_at)), 0) FROM season_cutover_readiness WHERE from_season_id = '${S6}'`,
  A04: `SELECT abs(count(*) - 1) FROM admin_log WHERE meta->>'source' = 'season_transition_phase' AND meta->>'status' = 'completed' AND meta->>'from_season_id' = '${S6}'`,
  A13: `SELECT count(*) FROM admin_log l CROSS JOIN LATERAL jsonb_array_elements(l.meta->'phases') p
      WHERE l.meta->>'source' = 'season_transition_phase' AND l.meta->>'status' = 'completed' AND l.meta->>'from_season_id' = '${S6}' AND p ? 'error'`,
  // Divisions
  C01: `SELECT sum(abs(expected - found)) FROM (SELECT w.expected, count(d.id) AS found FROM (VALUES (1, 1), (2, 2), (3, 4), (4, 4)) w(tier, expected)
      LEFT JOIN league_divisions d ON d.tier = w.tier AND COALESCE(d.squad, 'senior') = 'senior' AND d.retired_at IS NULL GROUP BY w.tier, w.expected) x`,
  C02: `SELECT count(*) FROM teams t JOIN rehearsal.teams_before b ON b.id = t.id WHERE ${MANAGER} AND t.parked_at IS NULL AND t.retired_at IS NULL
      AND t.league_division_id IS NULL AND b.league_division_id IS NOT NULL`,
  C03: `SELECT count(*) FROM teams t JOIN league_divisions d ON d.id = t.league_division_id WHERE d.retired_at IS NOT NULL`,
  C04: `SELECT count(*) FROM (SELECT t.league_division_id AS id, count(*) AS n FROM teams t JOIN league_divisions d ON d.id = t.league_division_id
      AND COALESCE(d.squad, 'senior') = 'senior' GROUP BY 1) a WHERE a.n > GREATEST(24, (SELECT count(*) FROM rehearsal.teams_before b WHERE b.league_division_id = a.id))`,
  // Contracts and riders without a team
  D01: `SELECT count(*) FROM riders r JOIN teams t ON t.id = r.team_id WHERE ${MANAGER} AND NOT r.is_retired AND r.contract_end_season < 7`,
  D02: `SELECT count(*) FROM riders WHERE is_retired AND team_id IS NOT NULL`,
  D03: `SELECT count(*) FROM rehearsal.riders_before b JOIN riders r ON r.id = b.id
      WHERE b.team_id IS NOT NULL AND r.team_id IS NULL AND NOT r.is_retired AND (b.contract_end_season > 6 OR b.contract_end_season IS NULL)`,
  // Squads, market
  E01: `SELECT count(*) FROM (SELECT r.team_id FROM riders r JOIN teams t ON t.id = r.team_id WHERE NOT r.is_retired AND ${MANAGER} GROUP BY 1 HAVING count(*) > 60) x`,
  F01: `SELECT count(*) FROM auctions a JOIN riders r ON r.id = a.rider_id WHERE a.status IN ('active', 'extended') AND (r.is_retired OR a.created_at < TIMESTAMPTZ '2026-12-26T16:00:00Z')`,
  F02: `SELECT count(*) FROM transfer_listings l JOIN riders r ON r.id = l.rider_id JOIN rehearsal.riders_before b ON b.id = r.id
      WHERE l.status IN ('open', 'negotiating') AND r.team_id IS DISTINCT FROM l.seller_team_id AND b.team_id = l.seller_team_id`,
  // The board
  G01: `SELECT count(*) FROM board_mandates m JOIN teams t ON t.id = m.team_id WHERE m.season_number < 7 AND m.status IN ('active', 'proposed') AND NOT COALESCE(t.is_frozen, false)`,
  G02: `SELECT count(*) FROM (SELECT team_id FROM board_mandates WHERE season_number = 7 AND status IN ('active', 'proposed') GROUP BY 1 HAVING count(*) > 1) x`,
  G03: `SELECT count(*) FROM board_consequences WHERE layer = 6 AND status = 'active' AND expires_at_season_id IS NULL`,
  G04: `SELECT count(*) FROM (SELECT team_id FROM board_consequences WHERE layer = 6 AND status = 'active' GROUP BY 1 HAVING count(*) > 1) x`,
  // The new calendar
  H01: `SELECT 3 - count(*) FROM (SELECT COALESCE(r.squad, 'senior') FROM races r JOIN race_stage_schedule s ON s.race_id = r.id WHERE r.season_id = '${S7}' GROUP BY 1
      HAVING min(${LOCAL_DAY}) >= TIMESTAMP '2026-12-28 11:00' AND max(${LOCAL_DAY}) < TIMESTAMP '2027-01-24 00:00') x`,
  // A group with players, in any squad, must have races with stages.
  H02: `SELECT count(*) FROM league_divisions d WHERE d.retired_at IS NULL
      AND EXISTS (SELECT 1 FROM teams t WHERE d.id IN (t.league_division_id, t.u23_league_division_id, t.junior_league_division_id) AND NOT t.is_ai)
      AND NOT EXISTS (SELECT 1 FROM races r JOIN race_stage_schedule s ON s.race_id = r.id WHERE r.league_division_id = d.id AND r.season_id = '${S7}')`,
  H03: `SELECT count(*) FROM (SELECT 1 FROM races r JOIN race_stage_schedule s ON s.race_id = r.id WHERE r.season_id = '${S7}'
      GROUP BY r.league_division_id, ${LOCAL_DAY}::date HAVING count(DISTINCT s.game_day) > 5) x`,
  // Pay and value
  I01: `SELECT count(*) FROM riders r JOIN rehearsal.riders_before b ON b.id = r.id JOIN teams t ON t.id = r.team_id WHERE NOT t.is_ai AND r.team_id = b.team_id
      AND r.contract_end_season IS NOT DISTINCT FROM b.contract_end_season AND r.salary IS DISTINCT FROM b.salary`,
  I02: `SELECT count(*) FROM riders r JOIN rehearsal.riders_before b ON b.id = r.id WHERE r.team_id IS NOT NULL AND NOT r.is_retired AND r.market_value IS DISTINCT FROM b.market_value`,
  // Injuries, plans and money
  K01: `SELECT count(*) FROM rider_condition c JOIN riders r ON r.id = c.rider_id WHERE NOT r.is_retired AND (c.injured_until >= DATE '2026-12-27' OR c.injury_race_days_left > 0)`,
  K05: `SELECT count(*) FROM rehearsal.training_plans_before p JOIN riders r ON r.id = p.rider_id AND r.team_id = p.team_id AND NOT r.is_retired JOIN teams t ON t.id = p.team_id
      WHERE ${MANAGER} AND p.season_id = '${S6}' AND NOT EXISTS (SELECT 1 FROM training_plans n WHERE n.season_id = '${S7}' AND n.team_id = p.team_id AND n.rider_id = p.rider_id)`,
  K06: `SELECT count(*) FROM teams t JOIN rehearsal.teams_before b ON b.id = t.id LEFT JOIN (SELECT team_id, sum(amount) AS total FROM ${NEW_FINANCE} n GROUP BY 1) f ON f.team_id = t.id
      WHERE t.balance - b.balance <> COALESCE(f.total, 0)`,
  K07: `SELECT count(*) FROM (SELECT 1 FROM ${NEW_FINANCE} n GROUP BY team_id, type, reason_code, season_id, related_loan_id, related_entity_type, related_entity_id, description, amount HAVING count(*) > 1) x`,
  K08: `SELECT count(*) FROM (SELECT rider_id FROM rider_development_log WHERE season_number = 7 GROUP BY 1 HAVING count(*) > 1) x`,
  // No automatic loans for wages (owner 24/12): the balance goes below zero instead. Yes or no, never how many.
  // Such wages never mark a team either: only the debt ceiling does, and the old streak column is left alone.
  K09: `SELECT (EXISTS (SELECT 1 FROM ${NEW_FINANCE} n WHERE n.type = 'emergency_loan')
      OR EXISTS (SELECT 1 FROM teams t JOIN rehearsal.teams_before b ON b.id = t.id WHERE NOT t.is_ai AND (t.emergency_loan_streak IS DISTINCT FROM b.emergency_loan_streak
        OR (t.transfer_frozen AND NOT COALESCE(b.transfer_frozen, false) AND COALESCE(t.debt_breach_streak, 0) = 0))))::int`,
});

// One made-up breach per control that is easy to break. A control that stays green is no control.
export const PLANTS = Object.freeze({
  A02: `UPDATE seasons SET start_date = DATE '2026-12-26' WHERE id = '${S7}'`,
  A03: `UPDATE season_cutover_readiness SET form_reset_at = NULL WHERE from_season_id = '${S6}'`,
  C03: `UPDATE league_divisions SET retired_at = now() WHERE id = (SELECT league_division_id FROM teams WHERE league_division_id IS NOT NULL LIMIT 1)`,
  D02: `UPDATE riders SET is_retired = true WHERE id = (SELECT id FROM riders WHERE team_id IS NOT NULL AND NOT is_retired LIMIT 1)`,
  I01: `UPDATE riders SET salary = salary + 1 WHERE id = (SELECT r.id FROM riders r JOIN rehearsal.riders_before b ON b.id = r.id JOIN teams t ON t.id = r.team_id
      WHERE NOT t.is_ai AND r.team_id = b.team_id AND r.contract_end_season = b.contract_end_season AND r.salary IS NOT NULL LIMIT 1)`,
  H02: `DELETE FROM race_stage_schedule s USING races r WHERE r.id = s.race_id AND r.season_id = '${S7}' AND r.league_division_id =
      (SELECT d.id FROM league_divisions d WHERE d.squad = 'junior' AND d.retired_at IS NULL AND EXISTS (SELECT 1 FROM teams t WHERE t.junior_league_division_id = d.id AND NOT t.is_ai)
        AND EXISTS (SELECT 1 FROM races x JOIN race_stage_schedule y ON y.race_id = x.id WHERE x.league_division_id = d.id AND x.season_id = '${S7}') ORDER BY d.id LIMIT 1)`,
  K01: `UPDATE rider_condition SET injured_until = DATE '2027-01-10' WHERE rider_id = (SELECT c.rider_id FROM rider_condition c JOIN riders r ON r.id = c.rider_id WHERE NOT r.is_retired LIMIT 1)`,
  K06: `UPDATE teams SET balance = balance + 1 WHERE id = (SELECT id FROM teams WHERE NOT is_ai LIMIT 1)`,
  K09: `UPDATE teams SET emergency_loan_streak = COALESCE(emergency_loan_streak, 0) + 1 WHERE id = (SELECT t.id FROM teams t JOIN rehearsal.teams_before b ON b.id = t.id WHERE NOT t.is_ai LIMIT 1)`,
});
