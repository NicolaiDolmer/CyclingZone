// Diagnosis only (#9302), never merged: the old and the new functions side by side on the same rows.
//   --when=base   also measures the question with and without the new season's calendar, and leaves the new functions in place
//   --when=open   after the cutover; puts the old bodies back for the comparison, which is also the way back
//   J04 old with the calendar, J05 old when the new season's races are over, J06 new with the calendar (count = AI teams)
//   L04 teams where the answers differ, L05 new players who would get another place
import { readFileSync, writeFileSync } from 'node:fs';
import { argument, openDatabase, result, run, S7 } from './lib.mjs';

const NAMES = ['ai_team_retirement_reason', 'plan_ai_pool_retirements', 'reserve_ai_pool_retirements', 'replace_retired_ai_youth_group', 'smart_place_signup', 'consolidate_signup_overflow'];
await run(async () => {
  const db = await openDatabase();
  const bodies = async () => (await db.query(`SELECT pg_get_functiondef(p.oid) AS body FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1) ORDER BY p.oid`, [NAMES])).map(({ body }) => body);
  const timed = async () => {
    const started = performance.now();
    const rows = await db.query('SELECT id, public.ai_team_retirement_reason(id) AS reason FROM public.teams WHERE is_ai ORDER BY id');
    return { rows, ms: performance.now() - started };
  };
  const signups = async () => {
    const users = await db.query(`SELECT u.id FROM public.users u WHERE NOT EXISTS (SELECT 1 FROM public.teams t WHERE t.user_id = u.id) ORDER BY u.id LIMIT 12`);
    if (users.length < 3) throw new Error('too few users without a team');
    await db.query('BEGIN');
    try {
      await db.query('SET LOCAL ROLE service_role');
      const places = [];
      for (const [index, { id }] of users.entries()) {
        const [{ answer }] = await db.query("SELECT public.smart_place_signup($1, $2, 'Manager', $3, 100, 100, '2026-12-26T16:30:00Z') AS answer", [id, `Rehearsal ${index}`, index % 2 ? 3 : 4]);
        places.push([answer.status, answer.team?.league_division_id ?? null, answer.retired_team_id ?? null].join('|'));
      }
      return places;
    } finally { await db.query('ROLLBACK'); }
  };
  const differ = (one, other) => one.filter((value, index) => value !== other[index]).length + Math.abs(one.length - other.length);
  const reasons = ({ rows }) => rows.map(({ id, reason }) => `${id}|${reason}`);
  const fix = readFileSync('/app/scripts/season-rehearsal/inner/fix-9302.sql', 'utf8');

  if (argument('when') === 'base') {
    const old = await bodies();
    writeFileSync('/out/old-bodies.json', JSON.stringify(old));
    const [answers, places] = [await timed(), await signups()];
    result('J04', answers.rows.length, answers.ms / 1000, 'pass');
    await db.query('BEGIN');
    await db.query('SET LOCAL session_replication_role = replica');
    await db.query(`UPDATE public.races SET status = 'completed' WHERE season_id = '${S7}'`);
    const without = await timed();
    await db.query('ROLLBACK');
    result('J05', without.rows.length, without.ms / 1000, 'pass');
    await db.query('SET ROLE postgres');
    await db.query(fix);
    await db.query('RESET ROLE');
    const [later, laterPlaces] = [await timed(), await signups()];
    console.log(places, laterPlaces);
    result('J06', later.rows.length, later.ms / 1000, 'pass');
    result('L04', differ(reasons(answers), reasons(later)));
    result('L05', differ(places, laterPlaces));
    return;
  }
  const [answers, places] = [await timed(), await signups()];
  for (const body of JSON.parse(readFileSync('/out/old-bodies.json', 'utf8'))) await db.query(body);
  const [older, olderPlaces] = [await timed(), await signups()];
  console.log(places, olderPlaces);
  result('L04', differ(reasons(answers), reasons(older)));
  result('L05', differ(places, olderPlaces));
});
