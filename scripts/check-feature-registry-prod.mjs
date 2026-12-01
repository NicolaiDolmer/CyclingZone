#!/usr/bin/env node
// Read-only daily audit. Note-only contacts deliberately absent from app_config
// remain off by the registry contract; existing keys must agree with the state.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRegistry, validate } from './generate-feature-status.mjs';
import { evaluateFlags, normalizeFlagValue } from './check-feature-registry-flags.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function switchValue(value) {
  if (value === 'on' || value === 'true') return 'on';
  if (value === 'off' || value === 'false') return 'off';
  return value === 'beta' ? 'beta' : null;
}

export function evaluateProduction(entries, config) {
  const values = new Map(config.map(row => [row.key, normalizeFlagValue(row.value)]));
  const switches = new Map(config.map(({ key, value }) => [
    key, typeof value === 'boolean' || typeof value === 'string' ? switchValue(values.get(key)) : null,
  ]));
  const rows = [];
  for (const entry of entries) {
    // The structured flag is authoritative. Other keys in its note may be
    // dependencies or dates, and do not inherit this feature's state.
    if (entry.flag) {
      rows.push(...evaluateFlags([entry], values));
      continue;
    }
    const assigned = new Map();
    for (const match of (entry.note || '').matchAll(/\b([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+)\s*=\s*(on|off|true|false|beta)\b/gi)) {
      assigned.set(match[1], switchValue(normalizeFlagValue(match[2])));
    }
    const keys = new Set(assigned.keys());
    // Discover documented contacts independently of their production value.
    // Keep inferring unlabelled contacts from valid values for older notes.
    const note = (entry.note || '').replace(/`/g, '');
    const keyPattern = '[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+';
    const contactPatterns = [
      new RegExp('\\b(?:kontakt(?:en)?|kodekontakt(?:en)?|switch|flag(?:et)?|nøgle)\\s+(' + keyPattern + ')\\b', 'gi'),
      new RegExp('\\b(' + keyPattern + ')(?:,\\s*|\\s+)(?:seedes?|seedet|seeded)\\s+(?:on|off|true|false|beta)\\b', 'gi'),
      new RegExp('\\b(' + keyPattern + ')\\s+(?:is an?\\s+)?(?:kill[- ]switch)\\b', 'gi'),
    ];
    for (const pattern of contactPatterns) {
      for (const [, flag] of note.matchAll(pattern)) {
        if (values.has(flag)) keys.add(flag);
      }
    }
    for (const [flag] of note.matchAll(new RegExp('\\b' + keyPattern + '\\b', 'g'))) {
      if (switches.get(flag)) keys.add(flag);
    }
    for (const flag of keys) {
      if (values.has(flag) && !switches.get(flag)) {
        rows.push({ id: entry.id, flag, state: entry.state, value: '', level: 'FAIL', reason: 'note contact has an unsupported production value' });
        continue;
      }
      if (!assigned.has(flag)) {
        rows.push(...evaluateFlags([{ ...entry, flag }], values));
        continue;
      }
      // An explicitly documented operational kill switch has its own state.
      // A deliberately absent note-only contact is off by the registry contract.
      const actual = values.has(flag) ? switches.get(flag) : 'off';
      const matches = actual === assigned.get(flag);
      rows.push({ id: entry.id, flag, state: entry.state, value: values.get(flag) ?? '', level: matches ? 'OK' : 'FAIL', reason: matches ? '' : 'explicit note contact value does not match production' });
    }
  }
  return rows;
}

export async function readConfig({ url, key, fetchImpl = fetch }) {
  if (!url?.trim() || !key?.trim()) throw new Error('Production credentials required');
  const endpoint = new URL('/rest/v1/app_config', url.trim());
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw new Error('HTTPS production URL required');
  endpoint.searchParams.set('select', 'key,value');
  endpoint.searchParams.set('order', 'key.asc');
  endpoint.searchParams.set('limit', '1000');
  const rows = [];
  const seen = new Set();
  for (let offset = 0; ;) {
    endpoint.searchParams.set('offset', String(offset));
    let response;
    let page;
    try {
      response = await fetchImpl(endpoint.href, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { apikey: key.trim(), Authorization: `Bearer ${key.trim()}` },
      });
      if (!response.ok) throw new Error('HTTP error');
      page = await response.json();
    } catch {
      // Transport errors and response bodies can contain credentials or data.
      throw new Error('Production app_config read failed');
    }
    if (!Array.isArray(page) || page.some(row => !row || typeof row.key !== 'string' || !row.key || !Object.hasOwn(row, 'value'))) {
      throw new Error('Production app_config response invalid');
    }
    for (const row of page) {
      if (seen.has(row.key)) throw new Error('Production app_config pagination invalid');
      seen.add(row.key);
      rows.push(row);
    }
    // The server may cap pages below the requested limit. Only an empty page
    // proves exhaustion; advance by the actual response size to avoid gaps.
    if (page.length === 0) return rows;
    offset += page.length;
  }
}

async function main() {
  const envFile = resolve(ROOT, 'backend/.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const entries = parseRegistry(readFileSync(resolve(ROOT, 'docs/FEATURE_REGISTRY.yml'), 'utf8'));
  const errors = validate(entries);
  if (errors.length) throw new Error('FEATURE_REGISTRY validation failed');
  const config = await readConfig({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_KEY });
  const rows = evaluateProduction(entries, config);
  const failures = rows.filter(row => row.level === 'FAIL');
  for (const row of failures) console.error(`FAIL ${row.id} / ${row.flag}: ${row.reason}`);
  console.log(`Production registry: ${rows.length} contacts checked, ${failures.length} mismatches.`);
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch {
    console.error('Production registry audit failed: check credentials, registry and read-only app_config access.');
    process.exitCode = 1;
  }
}
