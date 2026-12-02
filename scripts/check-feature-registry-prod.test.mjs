import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseRegistry } from './generate-feature-status.mjs';
import { evaluateProduction, readConfig } from './check-feature-registry-prod.mjs';

test('old #8614 note-only contact is checked against production', () => {
  const entries = parseRegistry(readFileSync(new URL('../docs/FEATURE_REGISTRY.yml', import.meta.url), 'utf8'));
  const old = { ...entries.find(e => e.id === 'ai-team-frozen-state-8614'), state: 'building', note: 'ai_team_frozen_state_8614 seedes off' };
  delete old.flag;
  const rows = evaluateProduction([old], [{ key: 'ai_team_frozen_state_8614', value: 'on' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].level, 'FAIL');
  assert.equal(evaluateProduction([{ ...old, state: 'live' }], [{ key: 'ai_team_frozen_state_8614', value: true }])[0].level, 'OK');
});

test('note-only contacts flag unsupported production values regardless of feature state', () => {
  const fixtures = [
    { id: 'planner', state: 'building', note: 'planner_v2 seedes off' },
    { id: 'discord', state: 'live', note: 'Intern kontakt discord_player_dm, seedes on af migration' },
    { id: 'mail', state: 'live', note: 'mail_send_enabled is a kill switch.' },
  ];
  const config = [
    { key: 'planner_v2', value: 'paused' },
    { key: 'discord_player_dm', value: null },
    { key: 'mail_send_enabled', value: ['on'] },
  ];
  assert.deepEqual(evaluateProduction(fixtures, config).map(({ flag, level }) => [flag, level]), [
    ['planner_v2', 'FAIL'], ['discord_player_dm', 'FAIL'], ['mail_send_enabled', 'FAIL'],
  ]);
  assert.deepEqual(evaluateProduction(fixtures, []), []);
});

test('explicit flags retain live/off, beta, dormant and missing-key rules', () => {
  const entries = ['live', 'beta', 'dormant'].map(state => ({ id: state, state, flag: state }));
  assert.deepEqual(evaluateProduction(entries, [{ key: 'live', value: false }, { key: 'beta', value: 'beta' }, { key: 'dormant', value: 'on' }]).map(r => r.level), ['FAIL', 'OK', 'FAIL']);
  assert.equal(evaluateProduction([entries[0]], [])[0].level, 'FAIL');
});

test('notes match whole existing keys, without duplicates or arbitrary substrings', () => {
  const rows = evaluateProduction([{ id: 'a', state: 'building', note: 'feature_a and `feature_b`; removed_key; prefix_feature_c_suffix' }], [
    { key: 'feature_a', value: 'off' }, { key: 'feature_b', value: 'on' }, { key: 'feature_c', value: 'on' },
  ]);
  assert.deepEqual(rows.map(r => [r.flag, r.level]), [['feature_a', 'OK'], ['feature_b', 'FAIL']]);
});

test('a structured flag does not assign its feature state to note dependencies or dates', () => {
  const rows = evaluateProduction([{ id: 'week-plan', state: 'building', flag: 'week_plan', note: 'Requires training_page; effective_from is the start date.' }], [
    { key: 'week_plan', value: 'beta' }, { key: 'training_page', value: 'on' }, { key: 'effective_from', value: '2026-11-22' },
  ]);
  assert.deepEqual(rows.map(r => [r.flag, r.level]), [['week_plan', 'OK']]);
});

test('note-only contacts exclude model/date settings and respect explicit kill-switch state', () => {
  const entry = { id: 'mail', state: 'live', note: 'Model model_key = version-name; effective_from is a date. send_enabled=false is an operational kill switch.' };
  const config = [{ key: 'model_key', value: 'version-name' }, { key: 'effective_from', value: '2026-11-22' }, { key: 'send_enabled', value: 'off' }];
  assert.deepEqual(evaluateProduction([entry], config).map(r => [r.flag, r.level]), [['send_enabled', 'OK']]);
  assert.equal(evaluateProduction([entry], [{ key: 'send_enabled', value: true }])[0].level, 'FAIL');
  assert.equal(evaluateProduction([entry], [])[0].level, 'OK');
  assert.equal(evaluateProduction([{ ...entry, note: 'send_enabled=on' }], [])[0].level, 'FAIL');
});

test('read uses only GET, paginates deterministically and never returns partial data on error', async () => {
  const calls = [];
  const first = Array.from({ length: 1000 }, (_, i) => ({ key: `key_${i}`, value: false }));
  const fetchImpl = async (url, options) => {
    calls.push([new URL(url), options]);
    return { ok: true, json: async () => calls.length === 1 ? first : calls.length === 2 ? [{ key: 'last_key', value: 'on' }] : [] };
  };
  assert.equal((await readConfig({ url: 'https://example.supabase.co', key: 'synthetic', fetchImpl })).length, 1001);
  assert.deepEqual(calls.map(([url, options]) => [url.searchParams.get('offset'), url.searchParams.get('order'), options.method]), [['0', 'key.asc', 'GET'], ['1000', 'key.asc', 'GET'], ['1001', 'key.asc', 'GET']]);
  await assert.rejects(readConfig({ url: 'https://example.supabase.co', key: 'synthetic', fetchImpl: async () => ({ ok: false }) }), /read failed/);
  await assert.rejects(readConfig({ url: '', key: '' }), /required/);
  await assert.rejects(readConfig({ url: 'https://example.supabase.co', key: 'synthetic', fetchImpl: async () => ({ ok: true, json: async () => ({}) }) }), /invalid/);
});

test('a server page cap below the requested limit cannot hide contacts', async () => {
  const offsets = [];
  const fetchImpl = async url => {
    offsets.push(new URL(url).searchParams.get('offset'));
    return { ok: true, json: async () => offsets.length <= 2 ? [{ key: `key_${offsets.length}`, value: true }] : [] };
  };
  assert.equal((await readConfig({ url: 'https://example.supabase.co', key: 'synthetic', fetchImpl })).length, 2);
  assert.deepEqual(offsets, ['0', '1', '2']);
  await assert.rejects(readConfig({ url: 'https://example.supabase.co', key: 'synthetic', fetchImpl: async () => ({ ok: true, json: async () => [{ key: 'same_key', value: true }] }) }), /pagination invalid/);
});

test('dormant note-only keys in the actual registry flag an invalid row', () => {
  const registry = parseRegistry(readFileSync(new URL('../docs/FEATURE_REGISTRY.yml', import.meta.url), 'utf8'));
  const ids = ['race-time-limit-fatigue-7715', 'race-long-attack-7884'];
  const contacts = registry.filter(entry => ids.includes(entry.id));
  const rows = evaluateProduction(contacts, [
    { key: 'time_limit_fatigue_7715', value: 'paused' },
    { key: 'long_attack_7884', value: null },
  ]);
  assert.deepEqual(rows.map(({ id, level }) => [id, level]), ids.map(id => [id, 'FAIL']));
});
