#!/usr/bin/env node
// Read-only daily audit. Note-only contacts deliberately absent from app_config
// remain off by the registry contract; existing keys must agree with the state.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRegistry, validate } from './generate-feature-status.mjs';
import { evaluateFlags, normalizeFlagValue } from './check-feature-registry-flags.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

export function evaluateProduction(entries, config) {
  const values = new Map(config.map(row => [row.key, normalizeFlagValue(row.value)]));
  const contacts = [];
  for (const entry of entries) {
    const keys = new Set(entry.flag ? [entry.flag] : []);
    // Whole identifiers only: prose, removed code constants and partial key
    // matches must not manufacture a production contact.
    for (const token of (entry.note || '').matchAll(/\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g)) {
      if (values.has(token[0])) keys.add(token[0]);
    }
    for (const flag of keys) contacts.push({ ...entry, flag });
  }
  return evaluateFlags(contacts, values);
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
