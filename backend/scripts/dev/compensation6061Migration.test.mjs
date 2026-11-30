// #8606/#8679: the compensation migration may only widen required_tables.
// Fable review 29/11 caught an earlier draft that rebuilt
// apply_training_compensation_6061 from an old copy and silently rolled back two
// later prod fixes (#6490 rider_training_seen lookup, #8089 start condition).
// This test reads the newest earlier migration that defines the writer and fails
// if the #8606 file differs from it in anything but the required_tables array,
// and checks that array matches the tables the source-hash function digests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SOURCE_HASH_TABLES } from './compensation6061Source.mjs';

const DATABASE_DIR = fileURLToPath(new URL('../../../database/', import.meta.url));
const TARGET = '2026-11-26-8606-compensation-model-source-hashes.sql';
const WRITER = 'CREATE OR REPLACE FUNCTION public.apply_training_compensation_6061(';
const REQUIRED_TABLES = / required_tables text\[\]:=ARRAY\[([^\]]*)\];/;

const read = (name) => readFileSync(path.join(DATABASE_DIR, name), 'utf8').replace(/\r\n/g, '\n');

export function extractWriter(sql) {
  const start = sql.indexOf(WRITER);
  if (start < 0) return null;
  const open = /\bAS\s+(\$[A-Za-z_]*\$)/.exec(sql.slice(start));
  assert.ok(open, 'writer body must be dollar-quoted');
  const bodyStart = start + open.index + open[0].length;
  const close = sql.indexOf(`${open[1]};`, bodyStart);
  assert.ok(close > bodyStart, 'writer body must be closed');
  return sql.slice(start, close + open[1].length + 1);
}

export function parseRequiredTables(fn) {
  const match = REQUIRED_TABLES.exec(fn);
  assert.ok(match, 'writer must declare required_tables');
  return match[1].split(',').map((t) => t.trim().replace(/^'|'$/g, ''));
}

function newestEarlierWriter() {
  const earlier = readdirSync(DATABASE_DIR)
    .filter((name) => name.endsWith('.sql') && name < TARGET)
    .sort()
    .filter((name) => read(name).includes(WRITER));
  assert.ok(earlier.length > 0, 'an earlier writer definition must exist');
  const name = earlier.at(-1);
  return { name, fn: extractWriter(read(name)) };
}

test('#8606 writer equals the newest earlier definition except required_tables', () => {
  const { name, fn: base } = newestEarlierWriter();
  const ours = extractWriter(read(TARGET));
  assert.ok(ours, `${TARGET} must define the writer`);
  const neutral = (fn) => fn.replace(REQUIRED_TABLES, ' required_tables text[]:=ARRAY[<tables>];');
  assert.equal(neutral(ours), neutral(base), `writer drifted from ${name} beyond required_tables`);
});

test('#8606 writer keeps the later prod fixes (#6490, #8089)', () => {
  const ours = extractWriter(read(TARGET));
  assert.match(ours, /FROM public\.rider_training_seen WHERE rider_id=/);
  assert.doesNotMatch(ours, /training_day_runs/);
});

test('#8606 required_tables equals the source-hash tables (SQL and JS)', () => {
  const sql = read(TARGET);
  const tables = parseRequiredTables(extractWriter(sql));
  const sorted = [...tables].sort();
  assert.deepEqual(sorted, [...new Set(tables)].sort(), 'required_tables has duplicates');
  assert.deepEqual(sorted, [...SOURCE_HASH_TABLES].sort());
  const hashFn = sql.slice(sql.indexOf('training_compensation_6061_source_hashes('), sql.indexOf(WRITER));
  const digested = [...hashFn.matchAll(/^\s*\('([a-z_]+)',\$q\$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(digested, sorted);
  const { fn: base } = newestEarlierWriter();
  for (const table of parseRequiredTables(base)) assert.ok(tables.includes(table), `dropped ${table}`);
});
