#!/usr/bin/env node
// PreToolUse-hook (matcher: mcp__.*__execute_sql).
// Et opslag i spillets database skal selv have en graense paa hoejst 15 sekunder (ejer-ja 31/12-2026).
//
// 31/12 stod databasen stille i tre minutter kort efter, at et opslag uden graense
// gennemsoegte hele traeningshistorikken. Standarden for opslag fra Claude er 2 minutter.
// Migrationer (apply_migration) er ikke omfattet; de har deres egen vej (#2642).

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAX_MS = 15_000;

const UNIT_MS = { '': 1, ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 };
const SET_TIMEOUT = /\bset\s+(?:(?:local|session)\s+)?statement_timeout\s*(?:=|to)\s*('[^']*'|[a-z0-9.]+)/gi;

function toMs(raw) {
  const match = /^(\d+)\s*(ms|s|min|h|d)?$/i.exec(raw.replaceAll("'", '').trim());
  return match ? Number(match[1]) * UNIT_MS[(match[2] ?? '').toLowerCase()] : Number.NaN;
}

/** Kommentarer fjernes, saa en graense i en kommentar ikke taeller. Tekster i '…' bevares. */
export function withoutComments(sql) {
  return sql.replace(/('(?:[^']|'')*')|--[^\n]*|\/\*[\s\S]*?\*\//g, (_all, text) => text ?? ' ').trim();
}

export function isLimited(sql) {
  const text = withoutComments(sql);
  const single = !/;\s*\S/.test(text);
  // Regner kun planen ud; koerer intet.
  if (single && /^explain\b/i.test(text) && !/^explain\s*(?:\([^)]*\banaly[sz]e\b|(?:verbose\s+)?analy[sz]e\b)/i.test(text)) return true;
  // Kan ikke staa sammen med SET i samme kald.
  if (single && /^(?:create\s+(?:unique\s+)?|drop\s+)index\s+concurrently\b/i.test(text)) return true;
  // Kun den foerste saetning goer graensen gaeldende for resten.
  if (!/^set\s+(?:(?:local|session)\s+)?statement_timeout\b/i.test(text)) return false;
  if (/\breset\s+(?:statement_timeout|all)\b|set_config\s*\(\s*'statement_timeout'/i.test(text)) return false;
  const limits = [...text.matchAll(SET_TIMEOUT)].map(([, raw]) => toMs(raw));
  return limits.length > 0 && limits.every((ms) => ms > 0 && ms <= MAX_MS);
}

export function evaluate(input) {
  if (!/__execute_sql$/.test(String(input?.tool_name ?? ''))) return null;
  const sql = input?.tool_input?.query;
  if (typeof sql !== 'string' || isLimited(sql)) return null;
  return [
    'Blokeret: opslaget har ingen tidsgraense. Et tungt opslag kan laegge spillets database ned (31/12-2026).',
    "Begynd med:  set local statement_timeout='10s';  (hoejst 15s), og afgraens store tabeller, fx til én saeson.",
    'Er du i tvivl om stoerrelsen, saa koer EXPLAIN uden ANALYZE foerst. Bliver det stoppet, saa del det op.',
    'Koer det ikke uden om spaerren. Kan det ikke deles op, saa spoerg ejeren.',
  ].join('\n');
}

function main() {
  let input;
  try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return 0; }
  const problem = evaluate(input);
  if (!problem) return 0;
  process.stderr.write(`${problem}\n`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
