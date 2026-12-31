import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluate, isLimited } from './hooks/guard-prod-sql-timeout.mjs';

const tool = 'mcp__0447176e-dd14-40fa-aa2c-4d5692a6a8af__execute_sql';

test('opslag med en graense paa hoejst 15 sekunder slipper igennem', () => {
  for (const sql of [
    "set local statement_timeout='10s'; select 1",
    "SET statement_timeout TO '15000ms'; select 1;",
    'set session statement_timeout = 15000; select 1',
    "-- maaling\nset local statement_timeout='15s';\nselect 'a -- b'; select 2",
    'explain select * from riders',
    'explain (costs off) select * from riders',
    'create index concurrently if not exists x on riders (id)',
    'create unique index concurrently x on riders (id);',
  ]) assert.equal(isLimited(sql), true, sql);
});

test('opslag uden en rigtig graense bliver afvist', () => {
  for (const sql of [
    'select count(*) from training_rider_ticks',
    "set local statement_timeout='16s'; select 1",
    "set local statement_timeout='2min'; select 1",
    'set statement_timeout=0; select 1',
    'set statement_timeout to default; select 1',
    "-- set local statement_timeout='10s';\nselect 1",
    "/* set local statement_timeout='10s'; */ select 1",
    "select 1; set local statement_timeout='10s'",
    "set local statement_timeout='10s'; set statement_timeout='5min'; select 1",
    "set local statement_timeout='10s'; reset statement_timeout; select 1",
    "set local statement_timeout='10s'; select set_config('statement_timeout','0',true); select 1",
    'explain analyze select 1',
    'explain verbose analyze select 1',
    'explain (buffers, analyze) select 1',
    'explain select 1; select count(*) from riders',
    'create index x on riders (id)',
    '',
  ]) assert.equal(isLimited(sql), false, sql);
});

test('andre kald roeres ikke', () => {
  assert.equal(evaluate({ tool_name: tool.replace('execute_sql', 'apply_migration'), tool_input: { query: 'select 1' } }), null);
  assert.equal(evaluate({ tool_name: tool, tool_input: {} }), null);
  assert.equal(evaluate({ tool_name: 'Bash', tool_input: { query: 'select 1' } }), null);
});

test('hooken stopper kaldet med kode 2 og en forklaring', () => {
  const hook = fileURLToPath(new URL('./hooks/guard-prod-sql-timeout.mjs', import.meta.url));
  const run = (query) => spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: tool, tool_input: { query } }), encoding: 'utf8' });
  const blocked = run('select 1');
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /statement_timeout='10s'/);
  assert.equal(run("set local statement_timeout='10s'; select 1").status, 0);
});

test('hooken er bundet i projektets indstillinger', () => {
  const settings = JSON.parse(readFileSync(new URL('../.claude/settings.json', import.meta.url), 'utf8'));
  const binding = settings.hooks.PreToolUse.find(({ hooks }) => hooks.some(({ command }) => command.includes('guard-prod-sql-timeout.mjs')));
  assert.ok(new RegExp(`^(?:${binding.matcher})$`).test(tool));
});
