// G11: gradual aging (#8531) off and on.
//   --part=off  after a cutover with the switch off: no plan, and the whole fall is remembered
//   --part=on   after a cutover with the switch on: the same fall is planned and has not happened yet
//   --part=plan the same for another scenario (G12), which has no run with the switch off to compare with
//   --part=middle  after a stop: some riders are aged. --part=more after the resumption: more are, so the stop was in the middle.
//               Neither looks at the plans, so G6B can use them with the switch off
import { readFileSync, writeFileSync } from 'node:fs';
import { argument, openDatabase, result, run, S7 } from './lib.mjs';

const ABILITIES = ['climbing', 'time_trial', 'flat', 'tempo', 'sprint', 'acceleration', 'punch', 'endurance', 'recovery', 'durability', 'descending',
  'cobblestone', 'positioning', 'aggression', 'tactics'];
const FILE = '/out/aging-off.json';
const MIDDLE = '/out/aging-middle.json';

/** rider:ability -> points lost in this cutover (a gain is negative). */
async function losses(db) {
  const rows = await db.query(`SELECT b.rider_id || ':' || key AS name, (to_jsonb(b)->>key)::int - (to_jsonb(a)->>key)::int AS lost
    FROM rehearsal.rider_derived_abilities_before b JOIN rider_derived_abilities a USING (rider_id) CROSS JOIN unnest($1::text[]) AS key
    WHERE to_jsonb(b)->>key IS DISTINCT FROM to_jsonb(a)->>key`, [ABILITIES]);
  return Object.fromEntries(rows.map(({ name, lost }) => [name, lost]));
}

await run(async () => {
  const db = await openDatabase();
  const planTable = await db.has('public.rider_aging_plan');
  if (argument('part') === 'off') {
    result('I10', planTable ? await db.count('SELECT count(*) FROM rider_aging_plan') : 0);
    const lost = await losses(db);
    // Without any fall at all the comparison below would prove nothing.
    result('I11', Object.values(lost).some((points) => points > 0) ? 0 : 1);
    writeFileSync(FILE, JSON.stringify(lost));
    return;
  }
  if (['middle', 'more'].includes(argument('part'))) {
    // A stop before or after the aging would prove nothing about the middle of it.
    const agedRiders = await db.count(`SELECT count(*) FROM rider_development_log WHERE season_id = '${S7}'`);
    const before = argument('part') === 'more' ? JSON.parse(readFileSync(MIDDLE, 'utf8')) : 0;
    result('I11', agedRiders > before ? 0 : 1);
    writeFileSync(MIDDLE, JSON.stringify(agedRiders));
    return;
  }
  if (!planTable) throw new Error('#8531 is not in the code under test');
  const off = argument('part') === 'on' ? JSON.parse(readFileSync(FILE, 'utf8')) : null;
  const now = await losses(db);
  const planned = Object.fromEntries((await db.query(`SELECT rider_id || ':' || ability AS name, count(*)::int AS points
    FROM rider_aging_plan WHERE season_id = '${S7}' GROUP BY 1`)).map(({ name, points }) => [name, points]));
  result('I12', Object.keys(planned).length ? 0 : 1);
  // Off = what falls at once + what is planned, for every ability of every rider from before the cutover.
  // A rider made by the cutover has another random id in the other run, so he cannot be found there.
  if (off) {
    const known = new Set((await db.query('SELECT rider_id FROM rehearsal.rider_derived_abilities_before')).map((row) => row.rider_id));
    const names = new Set([...Object.keys(off), ...Object.keys(now), ...Object.keys(planned).filter((name) => known.has(name.split(':')[0]))]);
    result('I13', [...names].filter((name) => (off[name] ?? 0) !== (now[name] ?? 0) + (planned[name] ?? 0)).length);
  }
  result('I14', Object.keys(planned).filter((name) => (now[name] ?? 0) > 0).length);
  result('I15', await db.count(`SELECT count(*) FROM rider_aging_plan p JOIN riders r ON r.id = p.rider_id LEFT JOIN teams t ON t.id = r.team_id
    WHERE p.season_id = '${S7}' AND (r.is_retired OR t.is_ai)`));
  result('I16', await db.count(`SELECT count(*) FROM rider_aging_plan WHERE applied_at IS NOT NULL OR due_date NOT BETWEEN DATE '2026-12-28' AND DATE '2027-01-22'`));
});
