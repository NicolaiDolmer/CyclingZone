#!/usr/bin/env node
// scripts/lint-race-read-access.mjs
//
// Vogter klientens laeseadgang til to tabeller (database/2026-12-31-race-read-access.sql):
//   race_entries          klienten laeser kun OPEN_COLUMNS, ogsaa i filter og sortering.
//   race_stage_timelines  klienten laeser den aldrig; brug GET /api/races/:raceId/timeline.
//
// 1. Siderne (frontend/src): et opslag paa andet afvises af databasen, og siden bliver tom.
//    Vagten finder det foer spillerne. Den kan ikke se et filter, der foerst saettes paa et
//    opslag gemt i en variabel; saa skriv opslaget i én kaede.
// 2. Migrationerne (database/20??-*.sql): ingen fil maa aabne tabellerne for klienten igen, hverken
//    med GRANT, en laeseregel, en visning, en kopi eller realtime. En SECURITY DEFINER-funktion ser den ikke.
//
// Skal et felt aabnes, er det en beslutning: tilfoej det til OPEN_COLUMNS i samme aendring.
//
// Brug: node scripts/lint-race-read-access.mjs     Exit: 0 = ingen fund, 1 = fund.

import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitStatements } from './lint-migration-idempotency.mjs';

export const OPEN_COLUMNS = new Set(['race_id', 'rider_id', 'team_id', 'is_auto_filled']);
const NAMES = /\b(race_entries|race_stage_timelines)\b/;
const COLUMN_METHODS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'not', 'order', 'filter',
  'contains', 'containedBy', 'overlaps', 'textSearch', 'likeAllOf', 'likeAnyOf', 'ilikeAllOf', 'ilikeAnyOf', 'isDistinct',
  'rangeGt', 'rangeGte', 'rangeLt', 'rangeLte', 'rangeAdjacent', 'regexMatch', 'regexIMatch', 'notIn']);
const UNREADABLE_METHODS = new Set(['or', 'match']);
const WRITE_METHODS = new Set(['insert', 'update', 'upsert', 'delete']);
// Tabellens egen oprettelse fra august; reglen fjernes igen af 2026-12-31-race-read-access.sql.
const KNOWN_FILES = new Set(['2026-08-17-2410-race-stage-timelines.sql']);
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** Kilden med kommentarer som mellemrum, og dens strenge. En '- eller "-streng slutter senest ved linjeskift. */
function readSource(source) {
  const out = source.split('');
  const strings = [];
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/' && source[i - 1] !== ':') {
      const end = source.indexOf('\n', i); const to = end < 0 ? source.length : end;
      blank(i, to); i = to;
    } else if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2); const to = end < 0 ? source.length : end + 2;
      blank(i, to); i = to - 1;
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== c && (c === '`' || source[j] !== '\n')) j += source[j] === '\\' ? 2 : 1;
      strings.push({ start: i, end: j, value: source.slice(i + 1, j) });
      i = j;
    }
  }
  return { code: out.join(''), strings };
}

/** Slutningen af parentesen, der begynder ved `open`; tegn inde i strenge taeller ikke. */
function closeOf(code, open, stringAt) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const string = stringAt.get(i);
    if (string) { i = string.end; continue; }
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

function splitTop(text) {
  const parts = ['']; let depth = 0;
  for (const c of text) {
    if (c === '(') depth++; else if (c === ')') depth--;
    if (c === ',' && depth === 0) parts.push(''); else parts[parts.length - 1] += c;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Lukkede felter i en select-liste. En indlejret tabel, "navn:tabel(felter)", er ikke et felt. */
function closedColumns(list) {
  return splitTop(list).filter((part) => !/^[^()]*[^().]\(/.test(part) || /\.\w+\(\)$/.test(part))
    .map((part) => part.replace(/^\w+:(?!:)/, '').replace(/::.*$/, '').replace(/\.\w+\(\).*$/, '').replace(/->.*$/, '').trim())
    .filter((column) => !OPEN_COLUMNS.has(column));
}

export function scanClient(file, source) {
  if (!NAMES.test(source)) return [];
  const findings = [];
  const { code, strings } = readSource(source);
  const stringAt = new Map(strings.map((s) => [s.start, s]));
  const report = (at, message) => findings.push({ file, line: source.slice(0, at).split('\n').length, message });
  const literalArg = (open, close) => {
    let i = open + 1; while (/\s/.test(code[i])) i++;
    const string = stringAt.get(i);
    if (!string || string.value.includes('${')) return null;
    const next = code.slice(string.end + 1, close).trim();
    return next === '' || next.startsWith(',') ? string.value : null;
  };

  for (const string of strings) {
    const table = string.value.match(NAMES)?.[1];
    if (!table) continue;
    const from = string.value === 'race_entries' && /\.from\(\s*$/.test(code.slice(0, string.start));
    if (!from) { report(string.start, `${table} maa kun laeses med .from("race_entries").select(...) paa de aabne felter`); continue; }
    let at = code.indexOf(')', string.end) + 1;
    let first = true;
    for (;;) {
      const call = code.slice(at).match(/^\s*!?\??\.\s*(\w+)\s*(?:<[^()]*>)?\s*\(/);
      if (!call) break;
      const [text, method] = call;
      const open = at + text.length - 1;
      const close = closeOf(code, open, stringAt);
      if (first && WRITE_METHODS.has(method)) { first = false; break; }
      if (first && method !== 'select') break;
      if (method === 'select') {
        first = false;
        const list = literalArg(open, close);
        if (list === null) report(open, 'select paa race_entries skal have en fast liste med felter');
        else for (const column of closedColumns(list)) report(open, `race_entries.${column} er lukket for klienten`);
      } else if (UNREADABLE_METHODS.has(method)) {
        report(open, `.${method}() paa race_entries kan ikke kontrolleres; brug .eq() og .in()`);
      } else if (COLUMN_METHODS.has(method)) {
        // Filter eller sortering paa den indlejrede tabel er ikke et felt paa race_entries.
        if (/\b(foreignTable|referencedTable)\b/.test(code.slice(open, close))) { at = close + 1; continue; }
        const column = literalArg(open, close);
        if (column === null) report(open, `.${method}() paa race_entries skal have et fast feltnavn`);
        else if (!column.includes('.') && !OPEN_COLUMNS.has(column)) report(open, `race_entries.${column} er lukket for klienten`);
      }
      if (close < 0) break;
      at = close + 1;
    }
    if (first) report(string.start, 'opslaget paa race_entries skal have sin select(...) i samme kaede');
  }
  return findings;
}

const NOT_COLUMNS = new Set(['select', 'order', 'limit', 'offset', 'or', 'and', 'not.or', 'not.and', 'columns', 'on_conflict']);

/** Det, databasen ville afvise i en laesning fra browseren. Bruges af browserproeverne (e2e-base.js). */
export function closedInRequest(address) {
  const url = new URL(address);
  const name = url.pathname.match(/\/rest\/v1\/(\w+)$/)?.[1];
  const select = url.searchParams.get('select') ?? '*';
  if (name === 'race_stage_timelines' || (name !== 'race_entries' && NAMES.test(select))) return [`${name}: ${select}`];
  if (name !== 'race_entries') return [];
  const closed = closedColumns(select);
  for (const [key, value] of url.searchParams) {
    if (key === 'or' || key === 'and' || key === 'not.or' || key === 'not.and') closed.push(`${key}=${value}`);
    if (key === 'order') closed.push(...splitTop(value).map((part) => part.split('.')[0]).filter((c) => !c.includes('(') && !OPEN_COLUMNS.has(c)));
    if (!NOT_COLUMNS.has(key) && !key.includes('.') && !OPEN_COLUMNS.has(key)) closed.push(key);
  }
  return closed.map((what) => `race_entries.${what}`);
}

const CLIENT_ROLE = /\b(anon|authenticated|public)\b/i;
const table = (text) => text.match(NAMES)?.[1] ?? null;

/** Hvorfor saetningen aabner en af tabellerne for klienten, eller null. */
function opensTable(text, source) {
  for (const [, what, on, to] of text.matchAll(/\bGRANT\s+([\s\S]*?)\s+ON\s+([\s\S]*?)\s+TO\s+([^;']*)/gi)) {
    if (!CLIENT_ROLE.test(to) || !/\b(SELECT|ALL)\b/i.test(what)) continue;
    if (/\bALL\s+TABLES\s+IN\s+SCHEMA\b/i.test(on)) return 'GRANT paa alle tabeller aabner ogsaa race_entries og race_stage_timelines';
    const name = table(on) ?? (/%[Is]/.test(on) ? table(text) : null);
    if (!name) continue;
    const columns = what.match(/^SELECT\s*\(([^)]*)\)$/i)?.[1].split(',').map((c) => c.trim().replace(/"/g, '').toLowerCase());
    if (name === 'race_entries' && columns?.every((c) => OPEN_COLUMNS.has(c))) continue;
    return `GRANT aabner ${name} for klienten`;
  }
  const policy = text.match(/\bCREATE\s+POLICY\s+(?:"[^"]*"|\w+)\s+ON\s+(?:public\.)?"?race_stage_timelines"?\b([\s\S]*)/i);
  if (/\bALTER\s+POLICY\b[\s\S]*\bON\s+(?:public\.)?"?race_stage_timelines\b/i.test(text)) return 'en aendret regel paa race_stage_timelines skal skrives som DROP og CREATE';
  if (policy && !/\bFOR\s+(INSERT|UPDATE|DELETE)\b/i.test(policy[1])) return 'en laeseregel aabner race_stage_timelines for klienten';
  if (/\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\b/i.test(text) && table(text)) return `en visning over ${table(text)} gaar uden om adgangen`;
  if (/\b(CREATE|ALTER)\s+PUBLICATION\b/i.test(text) && !/\bPUBLICATION\s+\S+\s+DROP\b/i.test(text) && (table(text) || /\bALL\s+TABLES\b|\bTABLES\s+IN\s+SCHEMA\b/i.test(text))) return 'realtime sender race_entries eller race_stage_timelines til klienten';
  // En ny tabel i public kan laeses af klienten, indtil den lukkes. Det gaelder ogsaa en kopi.
  const copy = text.match(/\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?public"?\.)?"?(\w+)"?\s*(?:\([\w\s",]*\)\s*)?(?:WITH\s*\([^)]*\)\s*)?AS\b/i)
    ?? text.match(/\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?public"?\.)?"?(\w+)"?\s*\(\s*LIKE\b/i)
    ?? text.match(/\bSELECT\b[^;]*?\bINTO\s+(?:TABLE\s+)?public\.(\w+)\s+FROM\b/i);
  if (copy && table(text) && !new RegExp(`\\bREVOKE\\s+(?:ALL|SELECT)\\b[^;]*\\b${copy[1]}\\b[^;]*\\bauthenticated\\b|\\b${copy[1]}"?\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i').test(source)) {
    return `kopien ${copy[1]} af ${table(text)} kan laeses af klienten; luk den i samme fil`;
  }
  return null;
}

export function scanMigration(file, source) {
  if (KNOWN_FILES.has(basename(file))) return [];
  const statements = splitStatements(source);
  // Uden kommentarer: en REVOKE, der er slaaet fra, lukker ingen kopi.
  const code = statements.map(({ text }) => text).join(';\n');
  return statements.flatMap(({ text, line }) => {
    const message = opensTable(text, code);
    return message ? [{ file, line, message }] : [];
  });
}

export function clientFiles(dir = join(ROOT, 'frontend/src')) {
  return readdirSync(dir, { recursive: true }).map((name) => join(dir, String(name)).replaceAll('\\', '/'))
    .filter((name) => /\.(js|jsx|ts|tsx|mjs)$/.test(name) && !/\.test\.|\/preview\/|\/types\/database\.types\.ts$/.test(name));
}

function main() {
  const database = join(ROOT, 'database');
  const migrations = readdirSync(database).filter((name) => /^20\d\d-.*\.sql$/.test(name)).sort();
  const findings = [
    ...clientFiles().flatMap((name) => scanClient(name, readFileSync(name, 'utf8'))),
    ...migrations.flatMap((name) => scanMigration(join(database, name), readFileSync(join(database, name), 'utf8'))),
  ];
  for (const { file, line, message } of findings) console.error(`${file.replaceAll('\\', '/')}:${line}: ${message}`);
  if (findings.length) { console.error(`\n${findings.length} fund. Se toppen af scripts/lint-race-read-access.mjs.`); process.exit(1); }
  console.log(`race-read-access: ingen fund (${migrations.length} migrationer).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
