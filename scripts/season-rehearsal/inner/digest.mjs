// Is this run's outcome the same as an earlier one's? Every row the player can feel is turned into
// a fingerprint without times and technical ids, and the two sets are compared row for row.
// Teams and riders made by the cutover get random ids, so between two cutovers their rows are
// counted, not compared. Whether a new rider retires is drawn from his random id, and that decides if he loses
// his points at once (rider_wear) or gets a plan (rider_aging_plan): there the new riders who aged are counted.
// The races start from one and the same opened season: there every row is compared.
//   --part=save --name=whole      keeps this run's fingerprints for the rest of the job
//   --part=compare --name=whole   reports how many rows differ, per area
//   --area=season | training | races
//   --stopped=aging  the other run was not stopped, this one was, in the middle of the aging: are M12 and M20 only the riders from before the stop?
import { readFileSync, writeFileSync } from 'node:fs';
import { argument, openDatabase, result, run } from './lib.mjs';

// Random ids and links to rows with random ids. They differ in two runs with the same outcome.
const TECHNICAL = ['source_board_id', 'related_entity_id', 'related_id', 'actor_id', 'idempotency_key', 'metadata', 'before_balance', 'after_balance',
  'smart_signup_bootstrap_token', 'worker_token', 'session_id', 'rider_track'];
const NEW_FINANCE = 'NOT EXISTS (SELECT 1 FROM rehearsal.finance_before b WHERE b.id = t.id)';
const NEW_NOTICE = 'NOT EXISTS (SELECT 1 FROM rehearsal.notifications_before b WHERE b.id = t.id)';
const RACED = "t.race_id IN (SELECT r.id FROM races r WHERE r.season_id = '00000000-0000-0000-0000-000000000007')";
// How many rows a new rider gets here follows from his random id. That he is in one of them does not.
// The difference in his rows is shown for information only: M21 for wear and M22 for plans, marked as not tried.
const AGED = ['rider_wear', 'rider_aging_plan'];
const BY_CHANCE = { M21: 'rider_wear:new', M22: 'rider_aging_plan:new' };
export const NEW_AGED = `SELECT count(DISTINCT a.rider_id) FROM (${AGED.map((table) => `SELECT rider_id FROM ${table}`).join(' UNION ALL ')}) a
  WHERE NOT EXISTS (SELECT 1 FROM rehearsal.riders_before b WHERE b.id = a.rider_id)`;
const AREAS = {
  season: {
    M01: [['teams']],
    M02: [['riders']],
    M03: [['rider_condition'], ['rider_wear']],
    M04: [['rider_derived_abilities'], ['rider_aging_plan']],
    M05: [['finance_transactions', NEW_FINANCE]],
    M06: [['season_standings'], ['youth_season_standings'], ['league_divisions']],
    M07: [['board_mandates'], ['board_consequences'], ['board_profiles']],
    M08: [['rider_development_log', 'season_number = 7'], ['academy_graduation']],
    M09: [['transfer_listings'], ['loans']],
    M10: [['training_plans', "season_id = '00000000-0000-0000-0000-000000000007'"]],
    M11: [['hall_of_fame'], ['rider_champion_titles'], ['rider_reputation_events', 'season_id IS NOT NULL AND race_id IS NULL']],
    M12: [['notifications', NEW_NOTICE]],
    M20: [['rider_derived_ability_history', "source = 'season_transition' AND season_number = 7"]],
  },
  training: {
    M20: [['rider_derived_abilities']],
    M21: [['rider_condition']],
    M22: [['rider_training_scores', "tick_date = DATE '2026-12-26'"]],
  },
  races: {
    M30: [['race_results', RACED]],
    M31: [['race_stage_timelines', RACED]],
    M32: [['race_incidents', RACED], ['rider_condition']],
    M33: [['race_entries', RACED], ['season_standings']],
    M34: [['races', "t.season_id = '00000000-0000-0000-0000-000000000007'"], ['race_simulation_runs', RACED]],
    M35: ['race_stage_moments', 'race_stage_passages', 'race_day_participation', 'training_race_loads', 'rider_career_events', 'rider_reputation_events'].map((table) => [table, RACED]),
  },
};

/** SQL: which rows of a table can be compared with the other run's, given the area and the table's links. */
export function comparable(area, table, links) {
  if (area === 'races') return 'true';
  return links.map((name) => `(t.${name} IS NULL OR t.${name} IN (SELECT id FROM rehearsal.${(name === 'id' ? table : name).includes('team') ? 'teams' : 'riders'}_before))`).join(' AND ') || 'true';
}

async function fingerprints(db, area, [table, where = 'true']) {
  const columns = await db.query(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1
    AND (udt_name IN ('timestamptz', 'timestamp') OR column_name = ANY($2) OR (column_name = 'id' AND column_default ~ 'uuid' AND table_name NOT IN ('teams', 'riders')))`,
  [table, TECHNICAL]);
  const links = await db.query(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND udt_name = 'uuid'
    AND (column_name ~ '(^|_)(team|rider)_id$' OR (column_name = 'id' AND table_name IN ('teams', 'riders'))) ORDER BY 1`, [table]);
  const rows = await db.query(`SELECT CASE WHEN ${comparable(area, table, links.map(({ name }) => name))} THEN md5((to_jsonb(t) - $1::text[])::text) ELSE 'new' END AS print, count(*)::int AS n FROM public.${table} t WHERE ${where} GROUP BY 1`,
    [columns.map(({ name }) => name)]);
  if (!rows.length) console.error('empty', table);
  return Object.fromEntries(rows.map(({ print, n }) => [`${table}:${print}`, n]));
}

/** Red for the known reason: exactly the riders from before the stop lack their history (M20) and their notice (M12), or nobody does.
 *  A row too many is never the known reason: a notice sent twice must not hide behind one that is missing. */
export const otherReasons = (found, stop) => [[found.M20, stop.aged.length], [found.M12, stop.told]]
  .filter(([{ extra, missing }, expected]) => extra || (missing && missing !== expected)).length;

/** The same prints without the new riders' rows whose number is chance. Every known rider's row stays. */
export const withoutChance = (prints) => Object.fromEntries(Object.entries(prints).filter(([print]) => !Object.values(BY_CHANCE).includes(print)));

/** Rows found in one run only: extra are only in the first, missing are only in the other. */
export function differences(one, other) {
  let extra = 0;
  let missing = 0;
  for (const print of new Set([...Object.keys(one), ...Object.keys(other)])) {
    const difference = (one[print] ?? 0) - (other[print] ?? 0);
    if (difference > 0) extra += difference; else missing -= difference;
  }
  return { extra, missing };
}

/** A changed row is missing on one side and extra on the other: one difference. */
export function countDifferences(one, other) {
  const { extra, missing } = differences(one, other);
  return Math.max(extra, missing);
}

if (process.argv[1]?.endsWith('digest.mjs')) {
  await run(async () => {
    const db = await openDatabase();
    const file = `/out/digest-${argument('name')}.json`;
    const prints = {};
    const area = argument('area');
    for (const [check, tables] of Object.entries(AREAS[area])) {
      prints[check] = Object.assign({}, ...await Promise.all(tables.map((table) => fingerprints(db, area, table))));
    }
    if (area === 'season') prints.M02['riders:new, aged'] = await db.count(NEW_AGED);
    if (argument('part') === 'save') { writeFileSync(file, JSON.stringify(prints)); return; }
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    const compared = area === 'season' ? withoutChance : (all) => all;
    for (const check of Object.keys(prints)) result(check, countDifferences(compared(prints[check]), compared(saved[check])));
    const [M12, M20] = argument('stopped') === 'aging' ? ['M12', 'M20'].map((check) => differences(prints[check], saved[check])) : [];
    if (M12) result('I10', otherReasons({ M12, M20 }, JSON.parse(readFileSync('/out/aging-middle.json', 'utf8'))));
    if (area === 'season') {
      const [now, before] = [prints, saved].map((all) => Object.assign({}, ...Object.values(all)));
      for (const [check, print] of Object.entries(BY_CHANCE)) result(check, Math.abs((now[print] ?? 0) - (before[print] ?? 0)), 0, 'skip');
    }
  });
}
