import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ALL_LANGUAGES,
  languagesForFiles,
  partsForLanguages,
  extractFindings,
  newFindings,
  decideGate,
  uncoveredByAlerts,
  parseAlertsTsv,
} from './codeql-pr-gate.mjs';

const SCRIPT = fileURLToPath(new URL('./codeql-pr-gate.mjs', import.meta.url));

function sarif(results, rules = []) {
  return {
    runs: [
      {
        tool: {
          driver: { name: 'CodeQL', rules: [] },
          extensions: [{ name: 'codeql/javascript-queries', rules }],
        },
        results,
      },
    ],
  };
}

const RULES = [
  { id: 'js/command-line-injection', properties: { 'security-severity': '9.8' } },
  { id: 'js/path-injection', properties: { 'security-severity': '7.5' } },
  { id: 'js/unused-local-variable', properties: {} },
  { id: 'js/log-injection', properties: { 'security-severity': '6.1' } },
];

function result(ruleId, uri, line, extra = {}) {
  return {
    ruleId,
    message: { text: `${ruleId} here` },
    locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: line } } }],
    ...extra,
  };
}

function tmpRoot(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-gate-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
}

test('languages: docs-only PR analyseres ikke', () => {
  assert.deepEqual(languagesForFiles(['docs/NOW.md', 'README.md', 'pr-screens/a.html']), []);
});

test('languages: kode giver altid javascript-typescript', () => {
  assert.deepEqual(languagesForFiles(['frontend/src/App.jsx', 'docs/x.md']), ['javascript-typescript']);
  assert.deepEqual(languagesForFiles(['database/migrations/1.sql']), ['javascript-typescript']);
});

test('languages: actions og python kun ved deres filer', () => {
  assert.deepEqual(languagesForFiles(['.github/workflows/ci.yml']), ['javascript-typescript', 'actions']);
  assert.deepEqual(languagesForFiles(['tools/x/action.yaml']), ['javascript-typescript', 'actions']);
  assert.deepEqual(languagesForFiles(['scripts/a.py']), ['javascript-typescript', 'python']);
});

test('languages: aendret CodeQL-opsaetning analyserer alle sprog', () => {
  assert.deepEqual(languagesForFiles(['.github/codeql/codeql-config.yml']), ALL_LANGUAGES);
  assert.deepEqual(languagesForFiles(['.github/workflows/codeql.yml']), ALL_LANGUAGES);
});

test('languages: tom liste lukker (alle sprog)', () => {
  assert.deepEqual(languagesForFiles([]), ALL_LANGUAGES);
});

test('extract: kun high/critical, uden suppressede', () => {
  const root = tmpRoot({ 'a.js': 'x\n  exec(req.query.cmd);\n', 'b.js': 'fs.readFile(p)\n' });
  const doc = sarif(
    [
      result('js/command-line-injection', 'a.js', 2),
      result('js/path-injection', 'b.js', 1),
      result('js/unused-local-variable', 'a.js', 1),
      result('js/log-injection', 'a.js', 1),
      result('js/path-injection', 'b.js', 1, { suppressions: [{ kind: 'inSource' }] }),
    ],
    RULES,
  );
  const found = extractFindings([doc], root);
  assert.equal(found.length, 2);
  assert.equal(found[0].level, 'critical');
  assert.equal(found[0].key, 'js/command-line-injection|a.js|exec(req.query.cmd);');
  assert.equal(found[1].level, 'high');
});

test('newFindings: flyttet linje er ikke nyt; ekstra forekomst er', () => {
  const base = [{ key: 'r|a.js|exec(x)' }];
  assert.equal(newFindings([{ key: 'r|a.js|exec(x)' }], base).length, 0);
  assert.equal(newFindings([{ key: 'r|a.js|exec(x)' }, { key: 'r|a.js|exec(x)' }], base).length, 1);
  assert.equal(newFindings([{ key: 'r|b.js|exec(x)' }], base).length, 1);
});

function gate(overrides, files = {}) {
  return decideGate({
    languages: '["javascript-typescript"]',
    changes: 'success',
    analyze: 'success',
    baseline: 'success',
    readFindings: (kind, lang) => files[`${kind}-${lang}`] ?? null,
    ...overrides,
  });
}

test('gate: docs-only bestaar altid', () => {
  assert.equal(gate({ languages: '[]', analyze: 'skipped', baseline: 'skipped' }).ok, true);
});

test('gate: fejler hvis sprog-jobbet eller analysen fejlede', () => {
  assert.equal(gate({ changes: 'failure' }).ok, false);
  assert.equal(gate({ analyze: 'cancelled' }, { 'head-javascript-typescript': [] }).ok, false);
  assert.equal(gate({ baseline: 'failure' }, { 'head-javascript-typescript': [] }).ok, false);
});

test('gate: ingen fund bestaar', () => {
  assert.equal(gate({}, { 'head-javascript-typescript': [] }).ok, true);
});

test('gate: gamle fund paa main bestaar, nye fejler', () => {
  const old = { key: 'r|a.js|old()', ruleId: 'r', file: 'a.js', line: 1, severity: 8, level: 'high', message: '' };
  const fresh = { key: 'r|b.js|new()', ruleId: 'r', file: 'b.js', line: 3, severity: 9.8, level: 'critical', message: 'm' };
  assert.equal(gate({}, { 'head-javascript-typescript': [old], 'base-javascript-typescript': [old] }).ok, true);
  const res = gate({}, { 'head-javascript-typescript': [old, fresh], 'base-javascript-typescript': [old] });
  assert.equal(res.ok, false);
  assert.match(res.lines.join('\n'), /b\.js:3/);
});

test('gate: manglende fund-filer lukker', () => {
  assert.equal(gate({}, {}).ok, false);
  const f = { key: 'k', ruleId: 'r', file: 'a', line: 1, severity: 8, level: 'high', message: '' };
  assert.equal(gate({}, { 'head-javascript-typescript': [f] }).ok, false);
});

test('CLI: extract + gate end-to-end', () => {
  const root = tmpRoot({ 'a.js': 'exec(req.query.cmd);\n' });
  const sarifDir = path.join(root, 'sarif');
  fs.mkdirSync(sarifDir);
  fs.writeFileSync(
    path.join(sarifDir, 'javascript.sarif'),
    JSON.stringify(sarif([result('js/command-line-injection', 'a.js', 1)], RULES)),
  );
  const out = path.join(root, 'findings');
  execFileSync('node', [SCRIPT, 'extract', '--sarif-dir', sarifDir, '--root', root, '--out', path.join(out, 'head-javascript-typescript.json')]);
  fs.writeFileSync(path.join(out, 'base-javascript-typescript.json'), JSON.stringify({ findings: [] }));
  const env = { ...process.env, GITHUB_STEP_SUMMARY: '' };
  const run = spawnSync(
    'node',
    [SCRIPT, 'gate', '--languages', '["javascript-typescript"]', '--changes', 'success', '--analyze', 'success', '--baseline', 'success', '--dir', out],
    { encoding: 'utf8', env },
  );
  assert.equal(run.status, 1);
  assert.match(run.stdout, /NYE high\/critical-fund/);
});

test('CLI: languages med ufuldstaendig liste giver alle sprog', () => {
  const root = tmpRoot({ 'files.txt': 'docs/a.md\n' });
  const out = execFileSync('node', [SCRIPT, 'languages', '--files', path.join(root, 'files.txt'), '--expected', '2'], { encoding: 'utf8' });
  assert.equal(out.split('\n')[0], `languages=${JSON.stringify(ALL_LANGUAGES)}`);
  const ok = execFileSync('node', [SCRIPT, 'languages', '--files', path.join(root, 'files.txt'), '--expected', '1'], { encoding: 'utf8' });
  assert.equal(ok.trim(), 'languages=[]\nparts=[]\npart_ids=[]');
});

test('prefilter: fund der alle staar som alarmer paa main (samme regel, fil, linje) er daekket', () => {
  const alerts = parseAlertsTsv('js/x\ta.test.js\t5\njs/x\ta.test.js\t9\n');
  const f = (line) => ({ ruleId: 'js/x', file: 'a.test.js', line });
  assert.equal(uncoveredByAlerts([f(5), f(9)], alerts).length, 0);
  assert.equal(uncoveredByAlerts([f(5), f(5)], alerts).length, 1, 'ekstra forekomst er ikke daekket');
  assert.equal(uncoveredByAlerts([f(6)], alerts).length, 1, 'flyttet linje kraever base-analyse');
});

test('prefilter: forældet alarm (fixed_at) daekker ikke et nyt fund paa samme linje', () => {
  const f = { ruleId: 'js/x', file: 'a.js', line: 5 };
  const stale = parseAlertsTsv('js/x\ta.js\t5\t2026-12-01T10:00:00Z\n');
  assert.equal(stale.length, 0, 'alarm med fixed_at springes over');
  assert.equal(uncoveredByAlerts([f], stale).length, 1);
  const open = parseAlertsTsv('js/x\ta.js\t5\t\n');
  assert.equal(uncoveredByAlerts([f], open).length, 0, 'aaben alarm (tom fixed_at) daekker stadig');
});

function prefilter(head, alertsText) {
  const root = tmpRoot({ 'head.json': JSON.stringify({ findings: head }) });
  if (alertsText !== undefined) fs.writeFileSync(path.join(root, 'alerts.tsv'), alertsText);
  const out = path.join(root, 'base.json');
  const stdout = execFileSync('node', [SCRIPT, 'prefilter', '--head', path.join(root, 'head.json'),
    '--alerts', path.join(root, 'alerts.tsv'), '--out', out], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return { stdout, base: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')).findings : null };
}

test('CLI prefilter: ingen fund, daekket, ikke daekket og manglende alarmer', () => {
  const f = { key: 'k', ruleId: 'js/x', file: 'a.test.js', line: 5, severity: 8, level: 'high', message: '' };
  assert.match(prefilter([], '').stdout, /high=0\nanalyze_base=false/);
  const covered = prefilter([f], 'js/x\ta.test.js\t5\n');
  assert.match(covered.stdout, /analyze_base=false/);
  assert.equal(covered.base[0].source, 'main-alerts');
  assert.match(prefilter([f], 'js/x\ta.test.js\t6\n').stdout, /analyze_base=true/);
  assert.match(prefilter([f]).stdout, /analyze_base=true/, 'alarmer kunne ikke hentes: analysér base');
  const stale = prefilter([f], 'js/x\ta.test.js\t5\t2026-12-01T10:00:00Z\n');
  assert.match(stale.stdout, /analyze_base=true/, 'nyt fund paa en forældet alarms linje kraever base-analyse');
  assert.equal(stale.base, null);
});

test('gate: fund daekket af mains alarmer bestaar', () => {
  const f = { key: 'k', ruleId: 'r', file: 'a', line: 1, severity: 8, level: 'high', message: '' };
  const res = gate({}, { 'head-javascript-typescript': [f], 'base-javascript-typescript': [{ ...f, source: 'main-alerts' }] });
  assert.equal(res.ok, true);
  assert.match(res.lines.join('\n'), /som alarmer paa main/);
});

test('parts: JavaScript i tre job, andre sprog i eet, docs-only ingen', () => {
  assert.deepEqual(partsForLanguages(ALL_LANGUAGES).map((p) => p.id), ['javascript-typescript-a', 'javascript-typescript-b', 'javascript-typescript-c', 'actions', 'python']);
  assert.deepEqual(partsForLanguages([]), []);
  for (const p of partsForLanguages(ALL_LANGUAGES)) assert.ok(fs.existsSync(p.config), p.config);
});

// Beviset for at ingen regel falder ud: a og c har hver EET include, og b har EET
// exclude med praecis de samme to moenstre, saa b er resten. Moenstrene maa ikke
// ramme den samme regel.
test('CodeQL-delene daekker tilsammen alle regler og ignorerer de samme mapper', () => {
  const read = (f) => fs.readFileSync(`.github/codeql/${f}`, 'utf8').replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '');
  const filter = (text) => text.match(/query-filters:\n([\s\S]*?)\n\n/)[1];
  const ignored = (text) => text.slice(text.indexOf('paths-ignore:')).trim();
  const [a, b, c, full] = ['pr-javascript-a.yml', 'pr-javascript-b.yml', 'pr-javascript-c.yml', 'codeql-config.yml'].map(read);
  const included = (text) => filter(text).match(/^ {2}- include:\n {6}query path: (\/.+\/)$/)[1];
  assert.equal(filter(b), `  - exclude:\n      query path:\n        - ${included(a)}\n        - ${included(c)}`);
  for (const part of [a, b, c]) assert.equal(ignored(part), ignored(full));
  assert.doesNotMatch(full, /query-filters/, 'main koerer alle regler samlet');
  // Et nyt topfelt (fx queries) skal i alle filer, ellers koerer PR'er faerre regler end main.
  const keys = (text) => [...text.matchAll(/^([\w-]+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys(full), ['name', 'paths-ignore']);
  for (const part of [a, b, c]) assert.deepEqual(keys(part), ['name', 'query-filters', 'paths-ignore']);

  const regex = (text) => new RegExp(included(text).slice(1, -1));
  const cwes = Array.from({ length: 1500 }, (_, n) => `Security/CWE-${String(n).padStart(3, '0')}/X.ql`);
  const paths = [...cwes, 'Performance/ReDoS.ql', 'AngularJS/X.ql', 'RegExp/X.ql', 'Electron/X.ql', 'Diagnostics/X.ql', 'Summary/X.ql'];
  assert.deepEqual(paths.filter((p) => regex(a).test(p) && regex(c).test(p)), []);
  assert.ok(regex(a).test('Security/CWE-079/Xss.ql') && regex(c).test('Security/CWE-918/RequestForgery.ql'));
});

test('gate: en fund-fil uden findings-liste er en fejl, ikke nul fund', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codeql-gate-'));
  const run = (content) => {
    fs.writeFileSync(path.join(dir, 'head-python.json'), content);
    return spawnSync(process.execPath, ['scripts/codeql-pr-gate.mjs', 'gate', '--dir', dir, '--languages', '["python"]', '--changes', 'success', '--analyze', 'success', '--baseline', 'success'], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  };
  assert.equal(run('{"findings":[]}').status, 0);
  assert.notEqual(run('{}').status, 0);
});

test('gate: mangler den ene del, er tjekket roedt', () => {
  const files = { 'head-javascript-typescript-a': [] };
  const result = decideGate({
    languages: '["javascript-typescript-a","javascript-typescript-b"]', changes: 'success', analyze: 'success', baseline: 'success',
    readFindings: (kind, id) => files[`${kind}-${id}`] ?? null,
  });
  assert.equal(result.ok, false);
});
