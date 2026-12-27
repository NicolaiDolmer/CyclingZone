import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseBoughtKnowledgeSwitch } from '../backend/lib/boughtRiderKnowledge8024.js';
import { parseRegistry } from './generate-feature-status.mjs';
import { evaluateProduction, OWN_FORMATS, readConfig } from './check-feature-registry-prod.mjs';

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

// #8505: denne kontakt er gemt som objekt og gjorde kontrollen rød hver nat fra 19/12.
const BOUGHT = 'bought_keeps_knowledge_8024';
const SWITCHED_ON = { mode: 'on', from: '2026-12-19T15:57:52Z' };
const SWITCHED_OFF = { mode: 'off', from: null };
const bought = (state, note = `Tændt 19/12; nøgle ${BOUGHT} (mode on).`) => ({ id: 'bought', state, note });
const judgeBought = (entry, value) => evaluateProduction([entry], [{ key: BOUGHT, value }]);

test('the { mode, from } switch is read and judged against the state like any other contact', () => {
  const level = (state, value) => judgeBought(bought(state), value).map(r => r.level);
  assert.deepEqual(level('live', SWITCHED_ON), ['OK']);
  assert.deepEqual(level('building', SWITCHED_OFF), ['OK']);
  assert.deepEqual(level('live', SWITCHED_OFF), ['FAIL'], 'live, men slukket');
  assert.deepEqual(level('building', SWITCHED_ON), ['FAIL'], 'ikke live, men tændt');
  assert.deepEqual(level('beta', SWITCHED_ON), ['FAIL'], 'beta, men tændt for alle');
  assert.equal(judgeBought(bought('live', `${BOUGHT}=off`), SWITCHED_ON)[0].level, 'FAIL', 'noten siger slukket');
});

const UNREADABLE = [
  {}, { mode: 'on' }, { mode: 'on', from: null }, { mode: 'on', from: 'snart' }, { mode: 'on', from: 5 },
  { mode: 'ON', from: SWITCHED_ON.from }, { mode: true, from: SWITCHED_ON.from }, { mode: 'clear' }, { mode: null },
  { state: 'on' }, [SWITCHED_ON], ['on'], null, 1, 'paused', 'on', true,
];

test('an unreadable contact still fails, and every other mismatch is reported in the same run', () => {
  const others = [
    { id: 'half-lit', state: 'beta', flag: 'half_lit' },
    { id: 'dark', state: 'live', note: 'kontakt dark_page' },
    { id: 'gone', state: 'live', flag: 'gone_key' },
    { id: 'fine', state: 'live', flag: 'fine_page' },
  ];
  for (const value of UNREADABLE) {
    const label = JSON.stringify(value);
    const rows = evaluateProduction([bought('live'), ...others], [
      { key: BOUGHT, value }, { key: 'half_lit', value: 'on' }, { key: 'dark_page', value: 'off' }, { key: 'fine_page', value: 'on' },
    ]);
    assert.deepEqual(rows.map(r => [r.id, r.level]), [
      ['bought', 'FAIL'], ['half-lit', 'FAIL'], ['dark', 'FAIL'], ['gone', 'FAIL'], ['fine', 'OK'],
    ], label);
    assert.match(rows[0].reason, /unsupported production value/, label);
    assert.equal(parseBoughtKnowledgeSwitch(value).on, false, `spillet læser ${label} som slukket`);
  }
  assert.equal(parseBoughtKnowledgeSwitch(SWITCHED_ON).on, true);
});

test('the object format is only accepted for its own key', () => {
  // Spillets fælles læser (evaluateFlagStage) kender ikke objekter, så en anden kontakt i det format er slukket.
  for (const value of [SWITCHED_ON, SWITCHED_OFF]) {
    for (const entry of [{ id: 'x', state: 'live', flag: 'flag_x' }, { id: 'x', state: 'building', flag: 'flag_x' }, { id: 'x', state: 'live', note: 'kontakt flag_x' }]) {
      const [row] = evaluateProduction([entry], [{ key: 'flag_x', value }]);
      assert.equal(row.level, 'FAIL');
      assert.match(row.reason, /unsupported production value/);
    }
  }
});

test('a structured flag with an unreadable value fails whatever the state', () => {
  for (const state of ['live', 'beta', 'building', 'dormant']) {
    for (const value of ['paused', null, { mode: 'clear' }, ['on'], 1]) {
      const [row] = evaluateProduction([{ id: 'x', state, flag: 'flag_x' }], [{ key: 'flag_x', value }]);
      assert.equal(row.level, 'FAIL', `${state} ${JSON.stringify(value)}`);
      assert.match(row.reason, /unsupported production value/);
    }
  }
  // 'admin' er kun et kendt trin for nøglerne i stageFlagCatalog.js: ikke tændt for spillerne.
  const admin = (flag, state) => evaluateProduction([{ id: 'nav', state, flag }], [{ key: flag, value: 'admin' }])[0].level;
  assert.deepEqual(['dormant', 'live', 'beta'].map(state => admin('phone_nav_9465', state)), ['OK', 'FAIL', 'FAIL']);
  assert.equal(admin('flag_x', 'dormant'), 'FAIL');
});

test('the injury reset has three names for "on"; every other value fails', () => {
  const key = 'season_injury_reset_mode';
  const judge = (state, value) => evaluateProduction([{ id: 'heal', state, flag: key }], [{ key, value }])[0];
  assert.deepEqual(['clear', 'cap', 'light', 'off'].map(value => [judge('live', value).level, judge('building', value).level]),
    [['OK', 'FAIL'], ['OK', 'FAIL'], ['OK', 'FAIL'], ['FAIL', 'OK']]);
  assert.match(judge('building', 'clear').reason, /flaget er taendt/);
  for (const value of ['on', 'Clear', true, null, 'toString', ['clear']]) {
    assert.match(judge('building', value).reason, /unsupported production value/, String(value));
  }
  const code = readFileSync(new URL('../backend/lib/seasonInjuryReset.js', import.meta.url), 'utf8');
  const modes = [...code.match(/const VALID_MODES = new Set\(\[([^\]]*)\]\)/)[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
  assert.ok(modes.length > 1);
  assert.deepEqual(modes.filter(mode => !OWN_FORMATS[key](mode)), [], 'spillet har en værdi, kontrollen ikke kender');
});

test('a contact with its own format is checked even when a note only mentions it', () => {
  for (const [key, on, bad] of [[BOUGHT, SWITCHED_ON, { mode: 'clear' }], ['season_injury_reset_mode', 'clear', 'on']]) {
    const levels = value => evaluateProduction([{ id: 'm', state: 'building', note: `Bygger på ${key} og price_model.` }],
      [{ key, value }, { key: 'price_model', value: { weight: 1 } }]).map(r => [r.flag, r.level]);
    assert.deepEqual(levels(on), [[key, 'FAIL']]);
    assert.deepEqual(levels(bad), [[key, 'FAIL']]);
  }
});
