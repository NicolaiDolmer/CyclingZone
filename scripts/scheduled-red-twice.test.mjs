import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIssueBody, classify, DISPATCH_LIMIT, provesFix, isGateOnly, LABEL_DESC, main, MARKER_LABEL, SCHEDULE_LIMITS, scheduledWorkflows } from './scheduled-red-twice.mjs';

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
  assert.deepEqual(scheduledWorkflows(dir), [{ file: 'a.yml', name: 'Alpha check', dryRun: 'none' }, { file: 'c.yaml', name: 'c.yaml', dryRun: 'none' }]);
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

function fakeGh({ runs, issue = null, jobs = {}, fail = [] }) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'run' && fail.includes(args[args.indexOf('--workflow') + 1])) throw new Error('HTTP 404: workflow not found\nmere');
    if (args[0] === 'run' && args[1] === 'view') return JSON.stringify({ jobs: jobs[args[2]] || [] });
    if (args[0] === 'run') {
      // Som gh: filtrér på --branch, nyeste først, og hold --limit.
      const file = args[args.indexOf('--workflow') + 1];
      const event = args[args.indexOf('--event') + 1];
      const branch = args.includes('--branch') ? args[args.indexOf('--branch') + 1] : null;
      const limit = Number(args[args.indexOf('--limit') + 1]);
      const all = (runs[`${file}:${event}`] || []).filter((r) => !branch || (r.headBranch ?? 'main') === branch);
      return JSON.stringify([...all].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, limit));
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

test('main: grøn manuel kørsel fra en anden branch eller med kun gate-jobbet retter intet', () => {
  const sched = { 'a.yml:schedule': [run('2026-12-14', 'failure', 31), run('2026-12-07', 'failure', 32)] };
  const gateOnly = [{ name: 'gate', conclusion: 'success' }, { name: 'report', conclusion: 'skipped' }];
  const other = { ...run('2026-12-15', 'success', 33), headBranch: 'fix/x' };
  const gate = { ...run('2026-12-16', 'success', 34), headBranch: 'main' };
  const opts = (dispatch) => { const { gh } = fakeGh({ runs: { ...sched, 'a.yml:workflow_dispatch': dispatch }, jobs: { 34: gateOnly } }); return { gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() }; };
  assert.equal(main(['--repo', 'o/r', '--dry-run'], opts([other, gate])).findings[0].state, 'red-twice');
  const real = { ...run('2026-12-17', 'success', 35), headBranch: 'main' };
  assert.equal(main(['--repo', 'o/r', '--dry-run'], opts([other, gate, real])).findings[0].state, 'fixed-pending');
});

test('main: loftet gælder før filtreringen, så der hentes flere, til to afgjorte kørsler er fundet', () => {
  const cancelled = Array.from({ length: SCHEDULE_LIMITS[0] }, (_, i) => run(`2026-12-14T${String(10 + i).padStart(2, '0')}:00`, 'cancelled', 100 + i));
  const { gh, calls } = fakeGh({ runs: { 'a.yml:schedule': [...cancelled, run('2026-12-07', 'failure', 41), run('2026-11-30', 'failure', 42)] } });
  const res = main(['--repo', 'o/r', '--dry-run'], { gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() });
  assert.deepEqual(res.findings[0].runs.map((r) => r.databaseId), [41, 42]);
  const limits = calls.filter((a) => a[0] === 'run' && a[1] === 'list' && a.includes('schedule')).map((a) => a[a.indexOf('--limit') + 1]);
  assert.deepEqual(limits, ['10', '40']);
});

test('classify: ufuldstændigt grundlag giver uafgjort, aldrig intet fund', () => {
  assert.equal(classify([run('2026-12-14', 'failure')], [], { scheduleComplete: false }).state, 'undecided');
  assert.equal(classify([], [], { scheduleComplete: false }).state, 'undecided');
  assert.equal(classify([run('2026-12-14', 'success')], [], { scheduleComplete: false }), null, 'en grøn seneste kørsel afgør det');
  const sched = [run('2026-12-14', 'failure'), run('2026-12-07', 'failure')];
  assert.equal(classify(sched, [], { dispatchComplete: false }).state, 'undecided');
  assert.equal(classify(sched, [{ ...run('2026-12-15', 'success'), headBranch: 'main' }], { dispatchComplete: false }).state, 'fixed-pending');
});

const many = (n, conclusion, start) => Array.from({ length: n }, (_, i) => run(new Date(Date.parse(start) - i * 60000).toISOString(), conclusion, `${conclusion}-${i}`));

test('main: over 100 ignorerede planlagte kørsler = uafgjort, og et åbent issue lukkes ikke', () => {
  const limit = SCHEDULE_LIMITS.at(-1);
  const { gh, calls } = fakeGh({ issue: 7, runs: { 'a.yml:schedule': [...many(limit, 'cancelled', '2026-12-14T23:00:00Z'), run('2026-12-07', 'failure', 1), run('2026-11-30', 'failure', 2)] } });
  const res = main(['--repo', 'o/r'], { gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() });
  assert.equal(res.findings[0].state, 'undecided');
  assert.ok(!calls.some((a) => a[0] === 'issue' && a[1] === 'close'), 'issuet må ikke lukkes');
  assert.ok(calls.some((a) => a[0] === 'issue' && a[1] === 'edit'));
  assert.match(res.body, /### Uafgjort \(1\)/);
});

test('main: fyldt loft af manuelle kørsler uden en gyldig grøn = uafgjort, ikke rød', () => {
  const { gh, calls } = fakeGh({ runs: {
    'a.yml:schedule': [run('2026-12-14', 'failure', 1), run('2026-12-07', 'failure', 2)],
    'a.yml:workflow_dispatch': many(DISPATCH_LIMIT, 'cancelled', '2026-12-17T23:00:00Z'),
  } });
  const res = main(['--repo', 'o/r', '--dry-run'], { gh, log: () => {}, now: NOW, workflowsDir: workflowsDir() });
  assert.equal(res.findings[0].state, 'undecided');
  const dispatch = calls.find((a) => a.includes('workflow_dispatch'));
  assert.equal(dispatch[dispatch.indexOf('--created') + 1], '>=2026-12-14', 'kun kørsler efter den seneste fejl hentes');
});

test('main: et workflow, der ikke kan læses, vælter ikke rapporten og lukker ikke issuet; --all tager deaktiverede med', () => {
  const dir = workflowsDir();
  writeFileSync(join(dir, 'b.yml'), "name: Beta\non:\n  schedule:\n    - cron: '0 5 * * 1'\n");
  const { gh, calls } = fakeGh({ issue: 7, fail: ['b.yml'], runs: { 'a.yml:schedule': [run('2026-12-14', 'success')] } });
  const res = main(['--repo', 'o/r'], { gh, log: () => {}, now: NOW, workflowsDir: dir });
  assert.deepEqual(res.findings.map((f) => [f.name, f.state, f.error]), [['Beta', 'error', 'HTTP 404: workflow not found']]);
  assert.ok(!calls.some((a) => a[0] === 'issue' && a[1] === 'close'));
  assert.match(res.body, /### Kunne ikke læses \(1\)/);
  assert.ok(calls.filter((a) => a[0] === 'run' && a[1] === 'list').every((a) => a.includes('--all')));
});

test('provesFix: kun en kørsel med markøren "(live)" beviser en rettelse, når workflowet har dry-run', () => {
  assert.equal(provesFix({ displayTitle: 'X' }), true);
  assert.equal(provesFix({ displayTitle: 'Weekly Engine Drift (dry-run)' }, 'marked'), false);
  assert.equal(provesFix({ displayTitle: 'Weekly Engine Drift (live)' }, 'marked'), true);
  // En ældre manuel kørsel fra før markøren: kan have været en dry-run, så den beviser intet.
  assert.equal(provesFix({ displayTitle: 'Weekly Engine Drift' }, 'marked'), false);
  assert.equal(provesFix({ displayTitle: 'Beta' }, 'unmarked'), false);
});

test('main: grøn dry-run efter to røde planlagte kørsler retter intet (Weekly Engine Drift)', () => {
  const DRIFT = "name: Drift\nrun-name: ${{ github.event_name != 'workflow_dispatch' && 'Drift' || (inputs.dry_run == 'true' && 'Drift (dry-run)' || 'Drift (live)') }}\non:\n  schedule:\n    - cron: '0 5 * * 1'\n  workflow_dispatch:\n    inputs:\n      dry_run:\n        default: 'false'\n";
  const UNMARKED = "name: Uden titel\non:\n  schedule:\n    - cron: '0 5 * * 1'\n  workflow_dispatch:\n    inputs:\n      dry_run:\n        default: 'false'\n";
  const both = mkdtempSync(join(tmpdir(), 'srt-'));
  writeFileSync(join(both, 'd.yml'), DRIFT);
  writeFileSync(join(both, 'u.yml'), UNMARKED);
  const sched = [run('2026-12-14', 'failure', 1), run('2026-12-07', 'failure', 2)];
  const dry = { ...run('2026-12-15', 'success', 3), headBranch: 'main', displayTitle: 'Drift (dry-run)' };
  const { gh } = fakeGh({ runs: { 'd.yml:schedule': sched, 'd.yml:workflow_dispatch': [dry], 'u.yml:schedule': sched, 'u.yml:workflow_dispatch': [{ ...dry, displayTitle: 'Uden titel' }] } });
  const res = main(['--repo', 'o/r', '--dry-run'], { gh, log: () => {}, now: NOW, workflowsDir: both });
  assert.deepEqual(res.findings.map((f) => [f.name, f.state]), [['Drift', 'red-twice'], ['Uden titel', 'red-twice']]);
  const onlyDrift = mkdtempSync(join(tmpdir(), 'srt-'));
  writeFileSync(join(onlyDrift, 'd.yml'), DRIFT);
  // En ældre grøn manuel kørsel uden markør (fra før run-name) retter intet.
  const old = { ...run('2026-12-15', 'success', 5), headBranch: 'main', displayTitle: 'Drift' };
  const { gh: gh3 } = fakeGh({ runs: { 'd.yml:schedule': sched, 'd.yml:workflow_dispatch': [old] } });
  assert.equal(main(['--repo', 'o/r', '--dry-run'], { gh: gh3, log: () => {}, now: NOW, workflowsDir: onlyDrift }).findings[0].state, 'red-twice');
  const real = { ...run('2026-12-16', 'success', 4), headBranch: 'main', displayTitle: 'Drift (live)' };
  const { gh: gh2 } = fakeGh({ runs: { 'd.yml:schedule': sched, 'd.yml:workflow_dispatch': [dry, real] } });
  assert.equal(main(['--repo', 'o/r', '--dry-run'], { gh: gh2, log: () => {}, now: NOW, workflowsDir: onlyDrift }).findings[0].state, 'fixed-pending');
});
