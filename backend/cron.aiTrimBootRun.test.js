// #9307: setInterval(60 min) counts from process start, so frequent deploys could
// postpone the AI cleanup indefinitely. One extra run must follow every boot, through
// the same guarded function and wrappers as the hourly one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./cron.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const tick = 'trackedTick("ai-trim heal sweep", monitorCron("ai-trim-heal", runAiTrimHealSweepGuarded, CRON_MONITOR_60MIN))';

test('#9307 the AI cleanup runs hourly and exactly once shortly after boot', () => {
  const flat = src.replace(/\s+/g, ' ');
  assert.ok(flat.includes(`setInterval( ${tick}, 60 * 60 * 1000 );`));
  assert.ok(flat.includes(`setTimeout( ${tick}, DEPLOY_OVERLAP_GRACE_MS );`));
  assert.equal(flat.split('runAiTrimHealSweepGuarded').length - 1, 3, 'one definition and two schedules');
});

test('#9307 both schedules share one overlap guard around the flag-gated sweep', () => {
  assert.match(src, /const runAiTrimHealSweepGuarded = singleFlight\(runAiTeamTrimHealSweepCron,/);
});
