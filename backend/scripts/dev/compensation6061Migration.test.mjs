// #8606/#8679: the compensation migration may only widen required_tables.
// Fable review 29/11 caught an earlier draft that rebuilt
// apply_training_compensation_6061 from an old copy and silently rolled back two
// later prod fixes (#6490 rider_training_seen lookup, #8089 start condition).
// This test reads the newest earlier migration that defines the writer and fails
// if the #8606 file differs from it in anything but the required_tables array,
// and checks that array matches the tables the source-hash function digests.
// #8910: the source hash also binds the development model. The engine's loaders
// (loadDevelopmentModel) run against a recording client, and every app_config key,
// private_config key, table and column they read must be digested by the newest
// training_compensation_6061_source_hashes, key for key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SOURCE_HASH_TABLES } from './compensation6061Source.mjs';
import { loadDevelopmentModel } from './8606LateRiderCompensation.mjs';
import { XP_TEST_PARAMS } from '../../lib/__fixtures__/developmentXpOffScenarios.js';
import { DEVELOPMENT_XP_FLAG_KEY, DEVELOPMENT_XP_FROM_DATE_KEY, DEVELOPMENT_XP_PARAMS_KEY } from '../../lib/developmentXpFlag.ts';
import { DEVELOPMENT_CURVE_B_FLAG_KEY, DEVELOPMENT_CURVE_B_PARAMS_KEY } from '../../lib/developmentCurveBFlag.ts';
import { CURVE_B_IGNITED_AT_CONFIG_KEY, CURVE_B_TRANSITION_MEMBERS_TABLE } from '../../lib/developmentCurveBTransition7382.ts';
import { ABILITY_CAP_PER_DATE_FLAG_KEY } from '../../lib/dailyTrainingEngine.js';
import { DEVELOPMENT_SCORE_V2_FLAG_KEY, DEVELOPMENT_SCORE_V2_PARAMS_ENV } from '../../lib/developmentScoreWiring.js';
import { RACE_DAY_CATCHUP_FLAG_KEY, RACE_DAY_CATCHUP_PARAMS_ENV } from '../../lib/raceCatchUpWiring.js';
import { SCORE_PARAMS, CATCHUP_PARAMS } from '../../lib/developmentScoreWiring.fixtures.js';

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

// ---------------------------------------------------------------------------
// #8910: the development model is bound by the source hash, key for key.

const HASH_FN = 'CREATE OR REPLACE FUNCTION public.training_compensation_6061_source_hashes(';

/** The newest migration that (re)defines the source-hash function: what prod runs after apply. */
function newestHashFunction() {
  const names = readdirSync(DATABASE_DIR).filter((name) => name.endsWith('.sql')).sort()
    .filter((name) => read(name).includes(HASH_FN));
  assert.ok(names.length > 0, 'a source-hash function must exist');
  const sql = read(names.at(-1));
  const start = sql.indexOf(HASH_FN);
  const end = sql.indexOf('$fn$;', start);
  assert.ok(end > start, 'source-hash function body must be closed');
  return { name: names.at(-1), body: sql.slice(start, end) };
}

/** Per digested table: its columns (alias stripped) and, for the config tables, the keys. */
export function parseDigest(body) {
  const topLevel = (list) => {
    const parts = []; let depth = 0; let part = '';
    for (const ch of list) {
      if (ch === ',' && depth === 0) { parts.push(part.trim()); part = ''; continue; }
      if (ch === '(') depth += 1; else if (ch === ')') depth -= 1;
      part += ch;
    }
    return [...parts, part.trim()];
  };
  const tables = {};
  for (const m of body.matchAll(/^\s*\('([a-z_0-9]+)',\$q\$SELECT (.+?) FROM public\.([a-z_0-9]+) ([a-z]+)\b(.*?)\$q\$\)/gm)) {
    const [, name, columns, from, alias, where] = m;
    assert.equal(from, name, `${name} must digest its own table`);
    const keys = (/key=ANY\(ARRAY\[([^\]]*)\]\)/.exec(where) ?? /key IN\(([^)]*)\)/.exec(where))?.[1]
      .split(',').map((k) => k.trim().replace(/^'|'$/g, '')) ?? null;
    // Plain columns only (alias.column); an expression such as COALESCE(...) AS x is not a raw column.
    const plain = topLevel(columns).map((c) => new RegExp(`^${alias}\\.([a-z_0-9]+)$`).exec(c)?.[1]).filter(Boolean);
    tables[name] = { columns: new Set(plain), keys };
  }
  return tables;
}

// A minimal PostgREST-like client that records every table, column, filter and config key read.
function recordingSupabase(store) {
  const reads = [];
  const field = (column) => /^(\w+)->>\w+$/.exec(column)?.[1] ?? column;
  const valueAt = (row, column) => {
    const json = /^(\w+)->>(\w+)$/.exec(column);
    if (!json) return row[column];
    const v = row[json[1]]?.[json[2]];
    return v == null ? null : String(v);
  };
  const from = (table) => {
    const read = { table, columns: new Set(), keys: [] };
    reads.push(read);
    const filters = [];
    const use = (column) => read.columns.add(field(column));
    const rows = () => (store[table] ?? []).filter((row) => filters.every((f) => f(row)));
    const q = {
      select: (columns) => { for (const c of columns.split(',')) if (c.trim() !== '*') use(c.trim()); return q; },
      eq: (column, value) => { use(column); if (column === 'key') read.keys.push(value); filters.push((r) => valueAt(r, column) === value); return q; },
      in: (column, values) => { use(column); filters.push((r) => values.includes(valueAt(r, column))); return q; },
      gte: (column, value) => { use(column); filters.push((r) => valueAt(r, column) >= value); return q; },
      lt: (column, value) => { use(column); filters.push((r) => valueAt(r, column) < value); return q; },
      order: (column) => { use(column); return q; },
      range: () => q,
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve, reject) => Promise.resolve({ data: rows(), error: null }).then(resolve, reject),
    };
    return q;
  };
  return { client: { from }, reads };
}

// Synthetic curve B params (the same as developmentCurveB.test.ts), not the calibration.
const CURVE_B_TEST_PARAMS = Object.freeze({
  rate: 10, levelExponent: 2, capExponent: 0.5,
  load: { fromAge: 16, fullAge: 24, floor: 0.5 },
  potentialCeiling: [0.5, 0.6, 0.7, 0.8, 0.9, 1],
});

// Every branch of the model on: per-date rule, curve B in its transition window, XP from an
// earlier start date (so the stored-bar payout looks up ticks, ownership, riders and teams).
// Udviklingsscore B and catch-up are off, as XP requires.
function fullModelStore({ scoreB = 'off', catchUp = 'off' } = {}) {
  return {
    app_config: [
      { key: ABILITY_CAP_PER_DATE_FLAG_KEY, value: 'on' },
      { key: DEVELOPMENT_SCORE_V2_FLAG_KEY, value: scoreB },
      { key: RACE_DAY_CATCHUP_FLAG_KEY, value: catchUp },
      { key: DEVELOPMENT_CURVE_B_FLAG_KEY, value: 'on' },
      { key: CURVE_B_IGNITED_AT_CONFIG_KEY, value: '2026-11-19' },
      { key: DEVELOPMENT_XP_FLAG_KEY, value: 'on' },
      { key: DEVELOPMENT_XP_FROM_DATE_KEY, value: '2026-11-15' },
    ],
    private_config: [
      { key: DEVELOPMENT_XP_PARAMS_KEY, value: XP_TEST_PARAMS },
      { key: DEVELOPMENT_CURVE_B_PARAMS_KEY, value: CURVE_B_TEST_PARAMS },
    ],
    [CURVE_B_TRANSITION_MEMBERS_TABLE]: [{ ignited_on: '2026-11-19', rider_id: 'r1', abilities: ['climbing'] }],
    training_rider_ticks: [],
    rider_ownership_events: [{ id: 'e1', rider_id: 'r1', from_team_id: 'team-a', to_team_id: 'team-b', occurred_at: '2026-11-18T10:00:00Z' }],
    riders: [{ id: 'r2', team_id: 'team-b', created_at: '2026-11-01T10:00:00Z', acquired_at: null }],
    teams: [{ id: 'team-a', user_id: 'user-a', is_ai: false, is_bank: false, is_test_account: false }],
  };
}
// Fixed test clock (AGENTS rule 16): the loaders and their private_config cache never read Date.now.
const FIXED_NOW_MS = Date.parse('2026-11-30T12:00:00Z');
const MODEL_ARGS = {
  now: () => FIXED_NOW_MS,
  dates: ['2026-11-20', '2026-11-21'],
  riderIds: ['r1', 'r2'],
  riders: [{ id: 'r1', team_id: 'team-b' }, { id: 'r2', team_id: 'team-b' }],
  abilityRows: [{ rider_id: 'r1', ability_progress: { climbing: 1.5 } }, { rider_id: 'r2', ability_progress: { climbing: 1.5 } }],
};
const quiet = async (fn) => {
  const { warn, error } = console;
  console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { console.warn = warn; console.error = error; }
};

test('#8910 every setting the development model reads is digested by the source hash', async () => {
  const { name, body } = newestHashFunction();
  const digest = parseDigest(body);
  assert.deepEqual(Object.keys(digest).sort(), [...SOURCE_HASH_TABLES].sort(), `${name} digests exactly SOURCE_HASH_TABLES`);

  const { client, reads } = recordingSupabase(fullModelStore());
  const model = await quiet(() => loadDevelopmentModel(client, MODEL_ARGS));

  // The scenario really ran every branch (otherwise the coverage check below proves nothing).
  assert.ok(model.capPerDateOn && model.curveB && model.xpFromDate, 'per-date rule, curve B and XP are on');
  assert.ok(MODEL_ARGS.dates.every((d) => model.xpByDate[d]), 'XP params loaded for every date');
  assert.ok(model.curveBTransitionByRider.r1, 'curve B transition roster was read');
  assert.deepEqual([...model.eligibleAfterIgnition].sort(), ['r1', 'r2'], 'stored-bar payout looked up ownership and teams');

  const keysRead = (table) => new Set(reads.filter((r) => r.table === table).flatMap((r) => r.keys));
  const appKeys = keysRead('app_config');
  const privateKeys = keysRead('private_config');
  for (const key of [ABILITY_CAP_PER_DATE_FLAG_KEY, DEVELOPMENT_SCORE_V2_FLAG_KEY, RACE_DAY_CATCHUP_FLAG_KEY, DEVELOPMENT_CURVE_B_FLAG_KEY,
    CURVE_B_IGNITED_AT_CONFIG_KEY, DEVELOPMENT_XP_FLAG_KEY, DEVELOPMENT_XP_FROM_DATE_KEY]) assert.ok(appKeys.has(key), `model reads app_config ${key}`);
  for (const key of [DEVELOPMENT_XP_PARAMS_KEY, DEVELOPMENT_CURVE_B_PARAMS_KEY]) assert.ok(privateKeys.has(key), `model reads private_config ${key}`);

  // Key for key: no setting the model reads may sit outside the hash.
  for (const key of appKeys) assert.ok(digest.app_config.keys.includes(key), `app_config ${key} is read by the model but not hashed`);
  for (const key of privateKeys) assert.ok(digest.private_config.keys.includes(key), `private_config ${key} is read by the model but not hashed`);
  // Table and column for column: every other read is digested too.
  for (const read of reads) {
    assert.ok(digest[read.table], `${read.table} is read by the model but not hashed`);
    for (const column of read.columns) assert.ok(digest[read.table].columns.has(column), `${read.table}.${column} is read by the model but not hashed`);
  }
});

// Udviklingsscore B and catch-up read their parameters from the process environment. No
// database hash can bind them, so an active one must stop the dry-run, never feed a payload.
async function withEnvParams(present, fn) {
  const keys = [DEVELOPMENT_SCORE_V2_PARAMS_ENV, RACE_DAY_CATCHUP_PARAMS_ENV];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  if (present) {
    process.env[DEVELOPMENT_SCORE_V2_PARAMS_ENV] = JSON.stringify(SCORE_PARAMS);
    process.env[RACE_DAY_CATCHUP_PARAMS_ENV] = JSON.stringify(CATCHUP_PARAMS);
  } else {
    for (const k of keys) delete process.env[k];
  }
  try { return await fn(); } finally {
    for (const k of keys) if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
  }
}

test('#8910 active Udviklingsscore B or catch-up (environment params) stops the compensation', async () => {
  for (const flags of [{ scoreB: 'on' }, { catchUp: 'on' }]) {
    await withEnvParams(true, async () => {
      const { client } = recordingSupabase(fullModelStore(flags));
      await assert.rejects(quiet(() => loadDevelopmentModel(client, MODEL_ARGS)), /not bound by the source hash/, JSON.stringify(flags));
    });
  }
});

test('#8910 flags on without environment params: today\'s model, nothing unbound, no stop', async () => {
  await withEnvParams(false, async () => {
    const { client } = recordingSupabase(fullModelStore({ scoreB: 'on', catchUp: 'on' }));
    const model = await quiet(() => loadDevelopmentModel(client, MODEL_ARGS));
    assert.equal(model.developmentScoreB, null);
    assert.equal(model.raceCatchUp, null);
  });
});
