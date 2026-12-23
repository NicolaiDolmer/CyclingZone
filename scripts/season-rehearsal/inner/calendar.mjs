// Builds one squad's S7 calendar with the same command as the plan for the day.
import { spawnSync } from 'node:child_process';
import { argument, openDatabase, result, run, S7 } from './lib.mjs';

await run(async () => {
  const squad = argument('squad');
  const db = await openDatabase();
  const built = () => db.count(`SELECT count(*) FROM races WHERE season_id = '${S7}' AND COALESCE(squad, 'senior') = $1`, [squad]);
  // Production may have its calendar already; then that one is rehearsed.
  const { status } = await built() > 0 ? { status: 0 } : spawnSync(process.execPath, ['--max-old-space-size=4096', '--import', new URL('./preload.mjs', import.meta.url).href,
    'scripts/buildSeasonCalendar.js', '--season', '7', '--first-day', '2026-12-28', '--race-days', '27', '--apply',
    ...(squad === 'senior' ? [] : ['--squad', squad])], { cwd: '/app/backend', stdio: 'inherit' });
  const races = await built();
  const check = { senior: 'H05', u23: 'H06', junior: 'H07' }[squad];
  if (!result(check, status === 0 && races > 0 ? 0 : 1)) throw new Error('calendar');
});
