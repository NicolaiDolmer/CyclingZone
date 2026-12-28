#!/usr/bin/env node
// CodeQL paa pull requests (ejer 17/12: "Merge og forebyg", Refs #9079).
//
// Tre kommandoer, brugt af .github/workflows/codeql.yml:
//
//   languages  Hvilke CodeQL-sprog en PR skal analyseres for. JavaScript/
//              TypeScript altid, actions kun ved workflow-/action-filer,
//              python kun ved .py-filer. En ren docs-PR giver [] (ingen
//              analyse; samlejobbet rapporterer alligevel). Kan fil-listen ikke
//              hentes helt, analyseres alle sprog (fejl lukker, ikke aabner).
//   extract    Laeser CodeQL's SARIF og skriver de high/critical-fund
//              (security-severity >= 7.0), med en noegle der overlever at
//              linjen flytter sig: regel + fil + linjens normaliserede tekst.
//   prefilter  Spring base-analysen over, naar hvert fund i PR'en allerede staar
//              som alarm paa main (aaben eller afvist) med samme regel, fil og
//              linje. Saa skrives base-filen ud fra PR'ens egne fund. Ellers (ogsaa
//              naar alarmerne ikke kunne hentes) analyseres base-commit'en.
//   gate       Samlejobbet. Fejler ved NYE high/critical-fund i PR'en
//              (fund i PR'ens HEAD som ikke ogsaa findes i base-commit'en),
//              ikke ved gamle fund paa main. Fejler ogsaa, hvis en noedvendig
//              analyse fejlede eller blev annulleret.
//
// Brug:
//   node scripts/codeql-pr-gate.mjs languages --all
//   node scripts/codeql-pr-gate.mjs languages --files <fil-liste.txt> --expected <antal>
//   node scripts/codeql-pr-gate.mjs extract --sarif-dir <dir> --root <kildemappe> --out <fil.json>
//   node scripts/codeql-pr-gate.mjs prefilter --head <head.json> --alerts <mains-alarmer.tsv> --out <base.json>
//   node scripts/codeql-pr-gate.mjs gate --languages <json> --changes <result> \
//        --analyze <result> --baseline <result> --dir <findings-mappe>

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ALL_LANGUAGES = ['javascript-typescript', 'actions', 'python'];

const DEFAULT_CONFIG = './.github/codeql/codeql-config.yml';

/**
 * Jobbene for en PR (#8505). JavaScript/TypeScript deles i tre samtidige job, der
 * tilsammen koerer alle regler; de andre sprog er eet job. `id` navngiver
 * fund-filerne, og samlejobbet kraever en fund-fil for hvert id.
 */
export function partsForLanguages(languages) {
  return languages.flatMap((language) => (language === 'javascript-typescript'
    ? ['a', 'b', 'c'].map((x) => ({ id: `${language}-${x}`, language, config: `./.github/codeql/pr-javascript-${x}.yml` }))
    : [{ id: language, language, config: DEFAULT_CONFIG }]));
}

export const HIGH_THRESHOLD = 7.0;
export const CRITICAL_THRESHOLD = 9.0;

// Filer der aldrig indeholder kode CodeQL analyserer (samme mapper som
// .github/codeql/codeql-config.yml's paths-ignore, plus markdown).
export function isDocsOnlyFile(file) {
  return /^docs\//.test(file) || /^pr-screens\//.test(file) || /\.md$/i.test(file);
}

export function languagesForFiles(files) {
  const list = files.map((f) => f.trim()).filter(Boolean);
  if (list.length === 0) return [...ALL_LANGUAGES];
  const code = list.filter((f) => !isDocsOnlyFile(f));
  if (code.length === 0) return [];
  // Aendret CodeQL-opsaetning: analysér alle sprog med den nye opsaetning, ikke
  // kun dem PR'en roerer. Det opdager IKKE en svaekket opsaetning (faerre queries,
  // flere ignorerede stier): sammenligningen bruger samme opsaetning paa begge
  // sider, saa det kraever review af diffen.
  if (code.some((f) => f.startsWith('.github/codeql/') || f === '.github/workflows/codeql.yml')) {
    return [...ALL_LANGUAGES];
  }
  const langs = ['javascript-typescript'];
  if (code.some((f) => /^\.github\/(workflows|actions)\//.test(f) || /(^|\/)action\.ya?ml$/.test(f))) {
    langs.push('actions');
  }
  if (code.some((f) => /\.py$/i.test(f))) langs.push('python');
  return langs;
}

function ruleIndex(run) {
  const map = new Map();
  const components = [run?.tool?.driver, ...(run?.tool?.extensions ?? [])];
  for (const comp of components) {
    for (const rule of comp?.rules ?? []) {
      if (rule?.id) map.set(rule.id, rule);
    }
  }
  return map;
}

export function normalizeLine(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function readLine(root, file, line, cache) {
  if (!file || !line) return '';
  if (!cache.has(file)) {
    let lines = null;
    try {
      lines = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
    } catch {
      lines = null;
    }
    cache.set(file, lines);
  }
  const lines = cache.get(file);
  return lines ? normalizeLine(lines[line - 1]) : '';
}

/** High/critical-fund fra et eller flere SARIF-dokumenter. */
export function extractFindings(sarifDocs, root) {
  const findings = [];
  const cache = new Map();
  for (const doc of sarifDocs) {
    for (const run of doc?.runs ?? []) {
      const rules = ruleIndex(run);
      for (const result of run?.results ?? []) {
        if ((result?.suppressions ?? []).length > 0) continue;
        if (result?.baselineState === 'absent') continue;
        const ruleId = result?.ruleId ?? result?.rule?.id;
        const rule = rules.get(ruleId);
        const severity = Number.parseFloat(rule?.properties?.['security-severity']);
        if (!Number.isFinite(severity) || severity < HIGH_THRESHOLD) continue;
        const loc = result?.locations?.[0]?.physicalLocation;
        const file = loc?.artifactLocation?.uri ?? '';
        const line = loc?.region?.startLine ?? 0;
        const text = readLine(root, file, line, cache);
        findings.push({
          key: `${ruleId}|${file}|${text}`,
          ruleId,
          file,
          line,
          severity,
          level: severity >= CRITICAL_THRESHOLD ? 'critical' : 'high',
          message: normalizeLine(result?.message?.text).slice(0, 300),
        });
      }
    }
  }
  return findings;
}

/** Fund i head, der ikke ogsaa staar i base (multiset paa noeglen). */
export function newFindings(head, base) {
  const remaining = new Map();
  for (const f of base) remaining.set(f.key, (remaining.get(f.key) ?? 0) + 1);
  const fresh = [];
  for (const f of head) {
    const left = remaining.get(f.key) ?? 0;
    if (left > 0) remaining.set(f.key, left - 1);
    else fresh.push(f);
  }
  return fresh;
}

/** Fund i head der ikke daekkes af mains alarmer (multiset paa regel|fil|linje). */
export function uncoveredByAlerts(head, alerts) {
  const left = new Map();
  for (const a of alerts) {
    const key = `${a.rule}|${a.path}|${a.line}`;
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  return head.filter((f) => {
    const key = `${f.ruleId}|${f.file}|${f.line}`;
    const n = left.get(key) ?? 0;
    if (n > 0) {
      left.set(key, n - 1);
      return false;
    }
    return true;
  });
}

// Linjer: regel, sti, linje og evt. fixed_at. En alarm med fixed_at findes ikke
// laengere i koden og daekker derfor intet: ellers ville et nyt fund paa samme
// regel, fil og gamle linje taelle som kendt. Workflowet filtrerer dem allerede
// fra (select(.fixed_at == null)); dette er anden linje i forsvaret.
export function parseAlertsTsv(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((l) => l.split('\t'))
    .filter((c) => c.length >= 3 && c[0] && c[1] && !(c[3] ?? '').trim())
    .map(([rule, path, line]) => ({ rule, path, line: Number.parseInt(line, 10) }));
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Samlejobbets afgoerelse. results: needs.<job>.result for changes/analyze/
 * baseline. readFindings(kind, language) giver fund-listen eller null, hvis
 * filen mangler.
 */
export function decideGate({ languages, changes, analyze, baseline, readFindings }) {
  const lines = [];
  if (changes !== 'success') {
    return { ok: false, lines: [`Kunne ikke afgoere hvilke sprog PR'en skal analyseres for (changes: ${changes || 'ukendt'}).`] };
  }
  let langs;
  try {
    langs = JSON.parse(languages || '');
  } catch {
    return { ok: false, lines: [`Ugyldig sprogliste: ${languages}`] };
  }
  if (!Array.isArray(langs)) return { ok: false, lines: [`Ugyldig sprogliste: ${languages}`] };
  if (langs.length === 0) {
    return { ok: true, lines: ['Ingen kode aendret (kun docs); ingen CodeQL-analyse noedvendig.'] };
  }
  if (analyze !== 'success') {
    return { ok: false, lines: [`CodeQL-analysen af PR'en blev ikke faerdig (analyze: ${analyze || 'ukendt'}).`] };
  }
  if (baseline !== 'success') {
    return { ok: false, lines: [`Sammenligningen med base blev ikke faerdig (baseline: ${baseline || 'ukendt'}).`] };
  }
  let ok = true;
  for (const lang of langs) {
    const head = readFindings('head', lang);
    if (!head) {
      ok = false;
      lines.push(`- ${lang}: fund-filen for PR'en mangler.`);
      continue;
    }
    if (head.length === 0) {
      lines.push(`- ${lang}: ingen high/critical-fund.`);
      continue;
    }
    const base = readFindings('base', lang);
    if (!base) {
      ok = false;
      lines.push(`- ${lang}: ${head.length} high/critical-fund, men fund-filen for base mangler.`);
      continue;
    }
    const fresh = newFindings(head, base);
    if (fresh.length === 0) {
      const viaAlerts = base.length > 0 && base.every((f) => f.source === 'main-alerts');
      lines.push(`- ${lang}: ${head.length} high/critical-fund, alle findes allerede ${viaAlerts ? 'som alarmer paa main' : 'paa base'} (ikke nye).`);
      continue;
    }
    ok = false;
    lines.push(`- ${lang}: ${fresh.length} NYE high/critical-fund:`);
    for (const f of fresh) {
      lines.push(`  - ${f.level} (${f.severity}) \`${f.ruleId}\` i \`${f.file}:${f.line}\`: ${f.message}`);
    }
  }
  return { ok, lines };
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else {
        args[key] = next;
        i += 1;
      }
    } else args._.push(a);
  }
  return args;
}

function cmdLanguages(args) {
  let langs;
  if (args.all) langs = [...ALL_LANGUAGES];
  else {
    let files = [];
    try {
      files = fs.readFileSync(args.files, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    } catch {
      files = [];
    }
    const expected = Number.parseInt(args.expected, 10);
    if (files.length === 0 || (Number.isFinite(expected) && files.length !== expected)) {
      console.error(`Fil-listen er ufuldstaendig (${files.length} af ${args.expected}); analyserer alle sprog.`);
      langs = [...ALL_LANGUAGES];
    } else langs = languagesForFiles(files);
  }
  process.stdout.write(`languages=${JSON.stringify(langs)}\n`);
  const parts = partsForLanguages(langs);
  process.stdout.write(`parts=${JSON.stringify(parts)}\npart_ids=${JSON.stringify(parts.map((p) => p.id))}\n`);
}

function cmdExtract(args) {
  const dir = args['sarif-dir'];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sarif'));
  if (files.length === 0) throw new Error(`Ingen SARIF-filer i ${dir}`);
  const docs = files.map((f) => readJson(path.join(dir, f)));
  const findings = extractFindings(docs, args.root || '.');
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, `${JSON.stringify({ findings }, null, 2)}\n`);
  console.log(`${findings.length} high/critical-fund skrevet til ${args.out}`);
  for (const f of findings) console.log(`  ${f.level} (${f.severity}) ${f.ruleId} ${f.file}:${f.line}`);
}

function cmdPrefilter(args) {
  const { findings } = readJson(args.head);
  let analyzeBase = findings.length > 0;
  if (analyzeBase && args.alerts && fs.existsSync(args.alerts)) {
    const alerts = parseAlertsTsv(fs.readFileSync(args.alerts, 'utf8'));
    if (alerts.length > 0 && uncoveredByAlerts(findings, alerts).length === 0) {
      analyzeBase = false;
      const known = findings.map((f) => ({ ...f, source: 'main-alerts' }));
      fs.mkdirSync(path.dirname(args.out), { recursive: true });
      fs.writeFileSync(args.out, `${JSON.stringify({ findings: known }, null, 2)}\n`);
      console.error(`Alle ${findings.length} fund staar allerede som alarmer paa main; base-analysen springes over.`);
    }
  }
  process.stdout.write(`high=${findings.length}\nanalyze_base=${analyzeBase}\n`);
}

function cmdGate(args) {
  const dir = args.dir || '.';
  const readFindings = (kind, lang) => {
    const file = path.join(dir, `${kind}-${lang}.json`);
    if (!fs.existsSync(file)) return null;
    const { findings } = readJson(file);
    if (!Array.isArray(findings)) throw new Error(`${file}: findings-listen mangler og maa ikke taelle som nul fund`);
    return findings;
  };
  const { ok, lines } = decideGate({
    languages: args.languages,
    changes: args.changes,
    analyze: args.analyze,
    baseline: args.baseline,
    readFindings,
  });
  const report = [`## CodeQL PR gate: ${ok ? 'bestaaet' : 'FEJLET'}`, '', ...lines, ''].join('\n');
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
  if (!ok) process.exitCode = 1;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const [cmd] = args._;
  if (cmd === 'languages') return cmdLanguages(args);
  if (cmd === 'extract') return cmdExtract(args);
  if (cmd === 'prefilter') return cmdPrefilter(args);
  if (cmd === 'gate') return cmdGate(args);
  console.error('Brug: codeql-pr-gate.mjs languages|extract|prefilter|gate ...');
  process.exitCode = 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
