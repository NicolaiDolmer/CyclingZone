// #7136: --apply opsiger ansatte, så det må ikke skrive noget, når tilmeldingen ikke er tændt for alle.
// Scriptet køres rigtigt mod en lokal server, der husker hvert kald.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./parkInactiveTeams.mjs', import.meta.url));

async function run(t, { flag, args }) {
  const calls = [];
  const server = createServer((req, res) => {
    const table = new URL(req.url, 'http://x').pathname.split('/').pop();
    calls.push({ method: req.method, table });
    const rows = {
      app_config: flag === undefined ? [] : [{ value: flag }],
      seasons: [{ id: '00000000-0000-4000-8000-000000000007', number: 7 }],
    }[table] ?? [];
    const single = req.headers.accept?.includes('vnd.pgrst.object');
    res.writeHead(single && !rows.length ? 406 : 200, { 'content-type': 'application/json', 'content-range': `0-0/${rows.length}` });
    res.end(JSON.stringify(single ? rows[0] ?? { code: 'PGRST116', details: 'The result contains 0 rows', message: 'no rows' } : rows));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  // Begge værdier er sat her, så en lokal .env aldrig bruges.
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    env: { ...process.env, SUPABASE_URL: `http://127.0.0.1:${server.address().port}`, SUPABASE_SERVICE_KEY: 'test' },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const [code] = await once(child, 'close');
  return { code, output, calls, writes: calls.filter((call) => !['GET', 'HEAD'].includes(call.method)) };
}

const APPLY = ['--apply', '--yes-i-am-sure'];

for (const flag of ['off', 'beta', undefined]) {
  test(`--apply stopper, før noget læses eller skrives, når tilmeldingen er ${flag ?? 'ikke sat'}`, async (t) => {
    const { code, output, calls, writes } = await run(t, { flag, args: APPLY });
    assert.equal(code, 1, output);
    assert.match(output, /season_signup_enabled/);
    assert.match(output, /Ingen writes udført/);
    assert.deepEqual(writes, []);
    assert.deepEqual([...new Set(calls.map((call) => call.table))], ['app_config']);
  });
}

test('--apply kører, når tilmeldingen er tændt', async (t) => {
  const { output, writes } = await run(t, { flag: 'on', args: APPLY });
  assert.ok(writes.length > 0, output);
});

test('tørkørslen virker stadig, når tilmeldingen er slukket', async (t) => {
  const { code, output, writes } = await run(t, { flag: 'off', args: [] });
  assert.equal(code, 0, output);
  assert.match(output, /DRY-RUN/);
  assert.deepEqual(writes, []);
});
