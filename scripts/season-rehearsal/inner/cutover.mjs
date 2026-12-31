// Runs the season cutover as the scheduler in production does (cron.js: the minute job around
// advanceSeasonCutover), and checks its answer.
//   --expect=not-due     one minute before 17:00: waits, and writes nothing
//   --expect=published   the new season opens; time per step
//   --expect=busy        another worker died holding the claim
//   --expect=not-open    no calendar: the new season must stay closed
//   --expect=again       the same call after the opening: nothing changes
//   --expect=resumed     after a stop: the new season is open in the end
//   --expect=stopped     a --kill is on its way
//   --press=yes          managers press "Train now" while it runs (train.mjs)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { argument, errorClass, openDatabase, openGame, result, run, S6, S7 } from './lib.mjs';
import { pressDuring } from './train.mjs';

const TIMES = { standings: 'T01', movement: 'T02', season_end: 'T03', sponsor_objectives: 'T04', fatigue: 'T05', injury: 'T06',
  form: 'T07', season_start: 'T08', opened: 'T09', finalization: 'T10' };
const ROWS_WRITTEN = `SELECT COALESCE(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) FROM pg_stat_user_tables WHERE schemaname = 'public'`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const refusals = () => (existsSync('/out/refused') ? readFileSync('/out/refused', 'utf8').split('\n').filter(Boolean).length : 0);

await run(async () => {
  const expected = argument('expect');
  const refusedBefore = refusals();
  const [db, supabase] = [await openDatabase(), await openGame()];
  await db.query('SELECT extensions.pg_stat_statements_reset()');
  // An idle connection hands in its row counts after ten seconds.
  const written = async () => { await sleep(12_000); return db.count(ROWS_WRITTEN); };
  const countsWrites = ['not-due', 'again'].includes(expected);
  const before = countsWrites ? await written() : 0;

  const { advanceSeasonCutover } = await import('/app/backend/lib/seasonTransition.js');
  const { createSeasonCutoverTick } = await import('/app/backend/lib/seasonCutoverTick9435.js');
  const { listSeasonCutoverBlockers, readPlannedCutoverAt, CUTOVER_NOT_DUE } = await import('/app/backend/lib/seasonCutoverStart9435.js');
  const { isAutomaticSeasonCutoverEnabled } = await import('/app/backend/lib/seasonCutover9302.js');
  const blockersNow = async (now) => {
    const { data, error } = await supabase.from('seasons').select('id,number').eq('status', 'active').single();
    if (error) throw error;
    return listSeasonCutoverBlockers({ supabase, fromSeason: data, now });
  };
  const alarms = [];
  const tick = createSeasonCutoverTick({
    isEnabled: () => isAutomaticSeasonCutoverEnabled(supabase),
    readPlannedAt: () => readPlannedCutoverAt(supabase),
    advance: (now) => advanceSeasonCutover({ supabase, now }),
    listBlockers: blockersNow,
    report: async (alarm) => { console.log('alarm', alarm); alarms.push(alarm); },
  });

  const stats = globalThis.rehearsalStats;
  const started = performance.now();
  const pressing = argument('press') === 'yes' ? pressDuring({ db, supabase, stats }).then(() => null, (error) => error) : null;
  const answer = await tick();
  const ended = performance.now();
  console.log('answer', answer);
  stats.ended = true;
  const pressError = await pressing;
  if (pressError) throw pressError;
  // The cutover starts the value run without waiting for it. Go on when the API has been quiet.
  while (stats.active > 0 || performance.now() - stats.lastEnd < 15_000) await sleep(500);

  if (expected === 'published') {
    let previous = started;
    for (const { phase, at } of stats.phases) {
      if (!TIMES[phase]) continue;
      result(TIMES[phase], 0, (at - previous) / 1000);
      previous = at;
    }
    result('T11', 0, (ended - started) / 1000);
    result('T12', 0, Math.max(0, stats.lastEnd - ended) / 1000);
    result('T13', 0, stats.longestMs / 1000);
    // The first whole run tells the stop points where the middle of a step is.
    if (!existsSync('/out/profile.json')) writeFileSync('/out/profile.json', JSON.stringify(stats.phases));
  }
  const failed = alarms.find(({ error }) => error)?.error;
  if (failed && expected !== 'not-open') throw failed;
  result('Q01', stats.slow);
  result('Q02', refusals() - refusedBefore);
  result('Q03', await db.count(`SELECT count(*) FROM extensions.pg_stat_statements WHERE max_exec_time > 15000 AND userid <> 'supabase_admin'::regrole`));

  const open = await db.count(`SELECT count(*) FROM seasons WHERE id = '${S7}' AND status = 'active'`);
  if (expected === 'published') result('A01', answer?.status === 'published' && open === 1 ? 0 : 1);
  if (expected === 'resumed') result('A14', ['published', 'already_published'].includes(answer?.status) && open === 1 ? 0 : 1);
  if (expected === 'busy') result('A05', answer?.status === 'busy' && open === 0 ? 0 : 1);
  if (expected === 'not-open') {
    // It must have done all the work before the opening, and then been refused for the calendar.
    // Stopped by the clock, or by any other error, proves nothing.
    const made = await db.count(`SELECT count(*) FROM seasons s JOIN season_cutover_readiness c ON c.from_season_id = '${S6}'
      WHERE s.id = '${S7}' AND s.status = 'upcoming' AND c.start_completed_at IS NOT NULL`);
    const refused = failed?.code === 'training_calendar_invalid';
    if (!result('A06', open === 0 && made === 1 && refused ? 0 : 1) && failed && !refused) result(errorClass(failed), 1);
  }
  if (expected === 'stopped') result('A12', 1); // it should not have come this far
  if (expected === 'not-due') {
    const direct = await advanceSeasonCutover({ supabase, now: new Date() });
    result('A07', (await blockersNow(new Date())).length);
    result('A08', answer?.skipped === 'not_due' && direct?.status === 'waiting' && direct.code === CUTOVER_NOT_DUE ? 0 : 1);
  }
  if (expected === 'again') result('A10', answer?.status === 'already_published' && open === 1 ? 0 : 1);
  if (countsWrites) result(expected === 'again' ? 'A11' : 'A09', await written() - before);
});
