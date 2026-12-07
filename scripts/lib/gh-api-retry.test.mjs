// #9278: gh_api_to_file proever kun igen ved 5xx/netvaerksfejl, med backoff,
// og skriver output atomisk. Koeres med en falsk `gh`, der afspiller en raekke
// svar, og en falsk `sleep`, der kun logger ventetiden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = join(dirname(fileURLToPath(import.meta.url)), 'gh-api-retry.sh').replace(/\\/g, '/');

// Hvert svar: { rc, out, err }. Den falske gh tager naeste svar pr. kald.
function run(responses, { delays = '5 15 30 60' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gh-api-retry-'));
  const d = dir.replace(/\\/g, '/');
  responses.forEach((r, i) => {
    writeFileSync(join(dir, `r${i + 1}.out`), r.out ?? '');
    writeFileSync(join(dir, `r${i + 1}.err`), r.err ?? '');
    writeFileSync(join(dir, `r${i + 1}.rc`), String(r.rc));
  });
  const fakeGh = `#!/bin/bash
n=$(( $(cat "${d}/calls" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "${d}/calls"
echo "$*" >> "${d}/args"
cat "${d}/r$n.out"
cat "${d}/r$n.err" >&2
exit "$(cat "${d}/r$n.rc")"
`;
  const fakeSleep = `#!/bin/bash
echo "$1" >> "${d}/sleeps"
`;
  writeFileSync(join(dir, 'gh'), fakeGh);
  writeFileSync(join(dir, 'sleep'), fakeSleep);
  chmodSync(join(dir, 'gh'), 0o755);
  chmodSync(join(dir, 'sleep'), 0o755);
  const script = `set -euo pipefail
source "${HELPER}"
gh_api_to_file "${d}/result.bin" "repos/o/r/actions/artifacts/1/zip"`;
  const res = spawnSync('bash', ['-c', script], {
    env: {
      ...process.env,
      GH_API_RETRY_GH: `${d}/gh`,
      GH_API_RETRY_SLEEP: `${d}/sleep`,
      GH_API_RETRY_DELAYS: delays,
    },
    encoding: 'utf8',
  });
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  const out = {
    status: res.status,
    stderr: res.stderr,
    calls: Number(read('calls') ?? 0),
    sleeps: (read('sleeps') ?? '').split('\n').filter(Boolean),
    result: read('result.bin'),
    partExists: existsSync(join(dir, 'result.bin.part')),
  };
  rmSync(dir, { recursive: true, force: true });
  return out;
}

test('succes i foerste forsoeg: ingen ventetid, filen skrives', () => {
  const r = run([{ rc: 0, out: 'ZIPDATA' }]);
  assert.equal(r.status, 0);
  assert.equal(r.calls, 1);
  assert.deepEqual(r.sleeps, []);
  assert.equal(r.result, 'ZIPDATA');
  assert.equal(r.partExists, false);
});

test('503 to gange, saa succes: backoff 5 og 15, filen er det sidste svar', () => {
  const r = run([
    { rc: 1, out: 'halv', err: 'gh: HTTP 503' },
    { rc: 1, out: 'halv2', err: 'gh: HTTP 503' },
    { rc: 0, out: 'HEL' },
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.calls, 3);
  assert.deepEqual(r.sleeps, ['5', '15']);
  assert.equal(r.result, 'HEL');
});

test('netvaerksfejl uden HTTP-kode proeves igen', () => {
  const r = run([
    { rc: 1, err: 'error connecting to api.github.com' },
    { rc: 0, out: 'OK' },
  ]);
  assert.equal(r.status, 0);
  assert.equal(r.calls, 2);
  assert.deepEqual(r.sleeps, ['5']);
});

test('4xx proeves aldrig igen og efterlader ingen fil', () => {
  const r = run([{ rc: 1, out: '{"message":"Not Found"}', err: 'gh: Not Found (HTTP 404)' }]);
  assert.notEqual(r.status, 0);
  assert.equal(r.calls, 1);
  assert.deepEqual(r.sleeps, []);
  assert.equal(r.result, null);
  assert.equal(r.partExists, false);
  assert.match(r.stderr, /HTTP 404 er ikke forbigaaende/);
});

test('vedvarende 5xx: 5 forsoeg med 5/15/30/60, saa fejl uden halv fil', () => {
  const r = run(Array.from({ length: 5 }, () => ({ rc: 1, out: 'x', err: 'gh: HTTP 502: Server Error' })));
  assert.notEqual(r.status, 0);
  assert.equal(r.calls, 5);
  assert.deepEqual(r.sleeps, ['5', '15', '30', '60']);
  assert.equal(r.result, null);
  assert.equal(r.partExists, false);
  assert.match(r.stderr, /alle 5 forsoeg fejlede/);
});

test('5xx efterfulgt af 4xx stopper ved 4xx', () => {
  const r = run([
    { rc: 1, err: 'gh: HTTP 503' },
    { rc: 1, err: 'gh: HTTP 410' },
  ]);
  assert.notEqual(r.status, 0);
  assert.equal(r.calls, 2);
  assert.deepEqual(r.sleeps, ['5']);
});
