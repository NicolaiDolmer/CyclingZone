// Does the database follow the moved clock, and does it keep walking at normal speed?
import { openDatabase, run } from './lib.mjs';

await run(async () => {
  const db = await openDatabase();
  const apart = async () => Math.abs(Number((await db.query('SELECT extract(epoch FROM clock_timestamp()) * 1000 AS ms'))[0].ms) - Date.now());
  for (let reading = 0; reading < 4; reading += 1) {
    if (await apart() > 2000) throw new Error('the database clock does not follow');
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  // A timeout must still fire after real seconds, not after the moved ones.
  const started = performance.now();
  let stopped = false;
  try { await db.query("SET statement_timeout = '2s'"); await db.query('SELECT pg_sleep(20)'); } catch { stopped = true; }
  const seconds = (performance.now() - started) / 1000;
  if (!stopped || seconds < 1.5 || seconds > 6) process.exit(3); // the clock itself is fine: outer/run.mjs tells the two apart
});
