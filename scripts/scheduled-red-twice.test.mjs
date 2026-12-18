import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIssueBody, classify, isGateOnly, LABEL_DESC, main, MARKER_LABEL, scheduledWorkflows } from './scheduled-red-twice.mjs';

const NOW = new Date('2026-12-18T07:30:00Z');

const run = (createdAt, conclusion, id = createdAt) => ({ createdAt, conclusion, databaseId: id, url: `https://x/${id}` });

test('classify: to røde i træk, ellers intet', () => {
  assert.equal(classify([run('2026-12-14', 'failure'), run('2026-12-07', 'failure')]).state, 'red-twice');
  assert.equal(classify([run('2026-12-14', 'success'), run('2026-12-07', 'failure')]), null);
  assert.equal(classify([run('2026-12-14', 'failure'), run('2026-12-07', 'success')]), null);
  assert.equal(classify([run('2026-12-14', 'failure')]), null, 'én kørsel er ikke to i træk');
  assert.equal(classify([]), null);
});

test('classify: annullerede og oversprungne kørsler springes over, timeout tæller som rød', () => {
  const runs = [run('2026-12-15', 'cancelled'), run('2026-12-14', 'timed_out'), run('2026-12-10', 'skipped'), run('2026-12-07', 'failure')];
  assert.deepEqual(classify(runs).runs.map((r) => r.createdAt), ['2026-12-14', '2026-12-07']);
});

test('classify: rækkefølgen fra API\'et betyder ikke noget', () => {
  assert.equal(classify([run('2026-12-07', 'failure'), run('2026-12-21', 'success'), run('2026-12-14', 'failure')]), null);
});

test('classify: grøn manuel kørsel efter seneste fejl = rettet, afventer planlagt kørsel', () => {
  const sched = [run('2026-12-14T21:00', 'failure'), run('2026-12-07T21:00', 'failure')];
  const res = classify(sched, [run('2026-12-15T20:30', 'success'), run('2026-12-01', 'success')]);
  assert.equal(res.state, 'fixed-pending');
  assert.equal(res.fix.createdAt, '2026-12-15T20:30');
  assert.equal(classify(sched, [run('2026-12-10', 'success'), run('2026-12-16', 'failure')]).state, 'red-twice', 'gammel eller rød manuel kørsel retter intet');
});

test('scheduledWorkflows: kun filer med schedule-trigger, navn fra name:', () => {
  const dir = mkdtempSync(join(tmpdir(), 'srt-'));
  writeFileSync(join(dir, 'a.yml'), "name: 'Alpha check'\non:\n  schedule:\n    - cron: '0 4 * * 1'\n");
  writeFileSync(join(dir, 'b.yml'), 'name: Beta\non:\n  push:\n    branches: [main]\n');
  writeFileSync(join(dir, 'c.yaml'), "on:\n  workflow_dispatch:\n  schedule:\n    - cron: '0 1 * * *'\n");
  writeFileSync(join(dir, 'notes.md'), 'schedule:\n');
  assert.deepEqual(scheduledWorkflows(dir), [{ file: 'a.yml', name: 'Alpha check' }, { file: 'c.yaml', name: 'c.yaml' }]);
});

test('label-beskrivelsen holder sig under GitHubs loft på 100 tegn', () => {
  assert.ok(LABEL_DESC.length <= 100, `${LABEL_DESC.length} tegn`);
});

test('buildIssueBody: begge sektioner med links', () => {
  const body = buildIssueBody([
    { file: 'a.yml', name: 'Alpha', state: 'red-twice', runs: [run('2026-12-14', 'failure', 1), run('2026-12-07', 'failure', 2)] },
    { file: 'b.yml', name: 'Beta', state: 'fixed-pending', runs: [run('2026-12-14', 'failure', 3), run('2026-12-07', 'failure', 4)], fix: run('2026-12-15', 'success', 5) },
  ], new Date('2026-12-18T01:00:00Z'), 'o/r');
  assert.match(body, /### Ret eller slet \(1\)/);
  assert.match(body, /\| Alpha \| \[`a\.yml`\]\(https:\/\/github\.com\/o\/r\/blob\/main\/\.github\/workflows\/a\.yml\) \| \[2026-12-14\]\(https:\/\/x\/1\), \[2026-12-07\]\(https:\/\/x\/2\) \|/);
  assert.match(body, /### Rettet, afventer næste planlagte kørsel \(1\)/);
  assert.match(body, /\| Beta \| .* \| \[2026-12-15\]\(https:\/\/x\/5\) \|/);
});

function fakeGh({ runs, issue = null, jobs = {} }) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'run' && args[1] === 'view') return JSON.stringify({ jobs: jobs[args[2]] || [] });
    if (args[0] === 'run') {
      const file = args[args.indexOf('--workflow') + 1];
      const event = args[args.indexOf('--event') + 1];
      return JSON.stringify(runs[`${file}:${event}`] || []);
    }
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(issue ? [{ number: issue }] : []);
    return '';
  };
  return { gh, calls };
}

function workflowsDir() {
  const dir = mkdtempSync(join(tmpdir(), 'srt-'));
  writeFileSync(join(dir, 'a.yml'), "name: Alpha\non:\n  schedule:\n    - cron: '0 4 * * 1'\n");
  return dir;
}

test('main: fund opretter label og issue', () => {
  const { gh, calls } = fakeGh({ runs: { 'a.yml:schedule': [run('2026-12-14', 'failure'), run('2026-12-07', 'failure')] } });
  const res = main(['--repo', 'o/r'], { gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() });
  assert.equal(res.findings.length, 1);
  assert.ok(calls.some((c) => c[0] === 'label' && c.includes(MARKER_LABEL) && c.includes('--force')));
  assert.ok(calls.some((c) => c[0] === 'issue' && c[1] === 'create' && c.includes(MARKER_LABEL)));
});

test('main: fund opdaterer et åbent issue i stedet for at lave et nyt', () => {
  const { gh, calls } = fakeGh({ runs: { 'a.yml:schedule': [run('2026-12-14', 'failure'), run('2026-12-07', 'failure')] }, issue: 42 });
  main(['--repo', 'o/r'], { gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() });
  assert.ok(calls.some((c) => c[0] === 'issue' && c[1] === 'edit' && c[2] === '42'));
  assert.ok(!calls.some((c) => c[1] === 'create'));
});

test('main: ingen fund lukker et åbent issue; dry-run skriver intet', () => {
  const green = { runs: { 'a.yml:schedule': [run('2026-12-14', 'success'), run('2026-12-07', 'failure')] }, issue: 42 };
  const a = fakeGh(green);
  main(['--repo', 'o/r'], { gh: a.gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() });
  assert.ok(a.calls.some((c) => c[0] === 'issue' && c[1] === 'close' && c[2] === '42'));
  const b = fakeGh({ runs: { 'a.yml:schedule': [run('2026-12-14', 'failure'), run('2026-12-07', 'failure')] } });
  main(['--repo', 'o/r', '--dry-run'], { gh: b.gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() });
  assert.ok(b.calls.every((c) => c[0] === 'run'));
});

test('main: ugyldigt repo afvises', () => {
  assert.throws(() => main(['--repo', 'bad repo'], { gh: () => '[]', log: () => {}, now: NOW }), /owner\/name/);
});

test('isGateOnly: kun gate kørte, resten sprunget over', () => {
  assert.equal(isGateOnly([{ name: 'gate', conclusion: 'success' }, { name: 'report', conclusion: 'skipped' }]), true);
  assert.equal(isGateOnly([{ name: 'gate', conclusion: 'success' }, { name: 'report', conclusion: 'success' }]), false);
  assert.equal(isGateOnly([{ name: 'audit', conclusion: 'success' }, { name: 'comment', conclusion: 'skipped' }]), false);
  assert.equal(isGateOnly([{ name: 'gate', conclusion: 'success' }]), false);
  assert.equal(isGateOnly([]), false);
});

test('main: grønne gate-only-kørsler imellem skjuler ikke to røde rapporter i træk (Weekly Engine Drift)', () => {
  const sched = [run('2026-12-15T00:18', 'failure', 11), run('2026-12-14T21:48', 'success', 12), run('2026-12-07T18:16', 'failure', 13), run('2026-12-07T16:29', 'success', 14)];
  const gateOnly = [{ name: 'gate', conclusion: 'success' }, { name: 'report', conclusion: 'skipped' }];
  const { gh } = fakeGh({ runs: { 'a.yml:schedule': sched }, jobs: { 12: gateOnly, 14: gateOnly } });
  const res = main(['--repo', 'o/r', '--dry-run'], { gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() });
  assert.equal(res.findings.length, 1);
  assert.deepEqual(res.findings[0].runs.map((r) => r.databaseId), [11, 13]);
});

test('main: en grøn kørsel, hvor rapporten faktisk kørte, bryder rækken', () => {
  const sched = [run('2026-12-15', 'failure', 21), run('2026-12-14', 'success', 22), run('2026-12-07', 'failure', 23)];
  const { gh } = fakeGh({ runs: { 'a.yml:schedule': sched }, jobs: { 22: [{ name: 'gate', conclusion: 'success' }, { name: 'report', conclusion: 'success' }] } });
  assert.equal(main(['--repo', 'o/r', '--dry-run'], { gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() }).findings.length, 0);
});
