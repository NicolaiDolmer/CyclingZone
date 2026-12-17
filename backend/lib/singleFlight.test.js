import test from 'node:test';
import assert from 'node:assert/strict';
import { singleFlight } from './singleFlight.js';

test('#9307 an overlapping call is skipped, and the next one runs again', async () => {
  let runs = 0;
  let skips = 0;
  let release;
  const job = singleFlight(() => { runs += 1; return new Promise((resolve) => { release = resolve; }); },
    { onSkip: () => { skips += 1; } });
  const first = job();
  await job();
  assert.deepEqual([runs, skips], [1, 1]);
  release();
  await first;
  const second = job();
  release();
  await second;
  assert.equal(runs, 2);
});

test('#9307 a failing run is rethrown and does not block the next one', async () => {
  let runs = 0;
  const job = singleFlight(async () => { runs += 1; if (runs === 1) throw new Error('boom'); return 'ok'; });
  await assert.rejects(job(), /boom/);
  assert.equal(await job(), 'ok');
});
