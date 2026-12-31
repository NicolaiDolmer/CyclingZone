// The season rehearsal runs on real player data in a public repo (#9302). These tests hold the
// promises that must not break: what the log can say, where the secret is, and how the copy is
// closed off. P0 in the workflow proves the same on a real runner.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { countPlanted, formatLine, filterStream, GROUPS, isPublicLine, isValidResult, RUNS, SWITCHED_ON, SWITCHES_ON } from './outer/report.mjs';
import { countDefaultRoutes, judge } from './outer/network-proof.mjs';
import { dockerArguments, dumpArguments, HELPER_SCHEMAS, TABLES_WITHOUT_ROWS } from './outer/dump.mjs';
import { authUserColumns, casesOf, CHANGED_TABLES, pendingMigrations, readResults, Rehearsal, validateSteps } from './outer/run.mjs';
import { parseRefs } from './outer/merge-refs.mjs';
import { CONTROLS, PLANTS } from './inner/controls.mjs';
import { verdicts, withoutNames } from './inner/count.mjs';
import { comparable, countDifferences, differences, NEW_AGED, otherReasons, withoutChance } from './inner/digest.mjs';
import { errorClass, rememberErrors } from './inner/lib.mjs';
import { countOutsideRule, NIGHT_DEMANDS, NIGHT_TEAMS } from './inner/train.mjs';
import { confirm, countOff, NOT_USED, readersOf } from './inner/switch.mjs';
import { isAuctionsCrossSeasonOn } from '../../backend/lib/auctionSeasonLimit8875.ts';
import { isGradualAgingOn } from '../../backend/lib/gradualAging8531.ts';
import { text as scenarioText } from './make-scenarios.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = readFileSync(path.join(HERE, '../../.github/workflows/season-cutover-rehearsal.yml'), 'utf8').replaceAll('\r\n', '\n');
const CODE = WORKFLOW.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
const PLAN = JSON.parse(readFileSync(path.join(HERE, 'inner/scenarios.json'), 'utf8'));
const PLANTED = ['Falsk Rytter', '9302feed-0000-4000-8000-00000009302a', '987654321', 'falsk-noegle-9302'];
const good = { check: 'A01', verdict: 'pass', violations: 0, seconds: 12 };

test('a line holds a run, a check number, a verdict, a count and seconds, and nothing else', () => {
  assert.equal(formatLine('K1', good), 'K1-A01 | bestået | 0 brud | 12 s');
  assert.equal(formatLine('G6', { ...good, verdict: 'fail', violations: 3 }), 'G6-A01 | ikke bestået | 3 brud | 12 s');
  assert.equal(formatLine('Falsk Rytter', good), null);
});

test('planted false values cannot become a line in any field', () => {
  for (const value of PLANTED) {
    for (const field of ['check', 'verdict', 'violations', 'seconds']) {
      assert.equal(isValidResult({ ...good, [field]: value }), false, `${field}=${value}`);
      assert.equal(formatLine('K1', { ...good, [field]: value }), null);
    }
    // An extra field is not an error, but it is never shown.
    assert.equal(formatLine('K1', { ...good, note: value }), 'K1-A01 | bestået | 0 brud | 12 s');
  }
  for (const bad of [null, [], 'A01', { ...good, verdict: 'toString' }, { ...good, violations: 987654321 }, { ...good, violations: 1.5 }, { ...good, check: 'A01\nFalsk' }]) {
    assert.equal(isValidResult(bad), false);
  }
});

test('the second filter drops errors, console output and crashes, also when they imitate a line', async () => {
  const shown = [];
  const dropped = await filterStream(Readable.from([
    'K1-A01 | bestået | 0 brud | 12 s\n', `ERROR:  duplicate key (name)=(${PLANTED[0]})\n`, `::warning::${PLANTED[3]}\n`,
    `K1-A02 | bestået | 0 brud | 1 s ${PLANTED[1]}\n`, `${PLANTED[2]} K1-A03 | bestået | 0 brud | 1 s\n`, `AggregateError: ${PLANTED[0]}\n    at x`,
  ]), (line) => shown.push(line));
  assert.deepEqual(shown, ['K1-A01 | bestået | 0 brud | 12 s\n']);
  assert.equal(dropped, 6);
  assert.equal(isPublicLine(`K1-A01 | bestået | 0 brud | 12 s\u2028${PLANTED[0]}`), false);
});

test('a crash in the tool shows a fixed number, not its text', () => {
  const work = mkdtempSync(path.join(tmpdir(), 'rehearsal-'));
  try {
    const raw = path.join(work, 'raw.log');
    writeFileSync(raw, '');
    const crash = spawnSync(process.execPath, [path.join(HERE, 'outer/run.mjs'), '--case', 'K1', '--app', path.join(work, PLANTED[0]), '--work', work, '--raw', raw],
      { encoding: 'utf8', env: { PATH: '', SystemRoot: process.env.SystemRoot } });
    assert.equal(crash.status, 1);
    assert.equal(crash.stdout, 'K1-X49 | ikke bestået | 1 brud | 0 s\n');
    assert.equal(crash.stderr, '');
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test('the workflow starts by hand from main only, and keeps nothing', () => {
  const on = /^on:\n([\s\S]*?)^concurrency:/m.exec(CODE)[1];
  assert.deepEqual([...on.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name), ['workflow_dispatch']);
  assert.match(CODE, /if: github\.ref == 'refs\/heads\/main' && github\.repository == 'NicolaiDolmer\/CyclingZone' && inputs\.case != 'P0'\n/);
  assert.match(CODE, /^permissions:\n {2}contents: read\n\n/m);
  for (const forbidden of [/services:/, /artifact/i, /actions\/cache/, /^\s*cache:/m, /pull_request/, /environment:/, /GITHUB_STEP_SUMMARY/, /set -x/]) {
    assert.doesNotMatch(CODE, forbidden);
  }
  assert.match(CODE, /package-manager-cache: false/);
  for (const [, uses] of CODE.matchAll(/uses: (\S+)/g)) assert.match(uses, /^actions\/(checkout|setup-node)@[0-9a-f]{40}$/);
  for (const [, image] of CODE.matchAll(/(?:REST|NODE)_IMAGE: (\S+)/g)) assert.match(image, /@sha256:[0-9a-f]{64}$/);
});

test('the secret is in the dump step alone, and that step runs code from main', () => {
  const steps = CODE.split(/^ {6}- (?:&\w+\n {8})?(?:name: )?/m).slice(1);
  const withSecret = steps.filter((step) => /secrets/i.test(step));
  assert.equal([...CODE.matchAll(/secrets/gi)].length, 1); // also catches secrets['X'] and toJSON(secrets)
  assert.equal(withSecret.length, 1);
  assert.match(withSecret[0], /^Copy production \(read only\)\n {8}env:\n/);
  assert.match(withSecret[0], /run: node tool\/scripts\/season-rehearsal\/outer\/dump\.mjs .* > \/dev\/null 2>&1/);
  assert.equal([...CODE.matchAll(/secrets\.(\w+)/g)].map(([, name]) => name).join(), 'SUPABASE_DB_URL');
  // A runner is handed every secret its job names. P0 has a job of its own that names none, and it
  // does everything the real job does except the dump.
  const [, real, check] = CODE.split(/^ {2}(?:rehearsal|tool-check):\n/m);
  assert.match(real, /^ {4}if: .* && inputs\.case != 'P0'\n/);
  assert.match(check, /^ {4}if: github\.ref == 'refs\/heads\/main' && .* && inputs\.case == 'P0'\n/);
  assert.doesNotMatch(check, /secrets/i);
  assert.deepEqual([...check.matchAll(/^ {6}- (.*)$/gm)].map(([, step]) => step), [...real.matchAll(/^ {6}- &(\w+)$/gm)].map(([, name]) => `*${name}`));
  // Only P0, which has no secret and no data, may take the tool from the branches under test.
  assert.match(CODE, /if \[ "\$CASE" = 'P0' \]; then root=app; else root=tool; fi/);
  // Inputs reach scripts as variables, never as text inside a command.
  for (const step of steps) assert.doesNotMatch(/run: ([\s\S]*)/.exec(step)?.[1] ?? '', /\$\{\{/);
  assert.match(CODE, /2> \/dev\/null \\\n\s+\| node "\$OUTER\/report\.mjs" 2> \/dev\/null/);
  // npm obeys the branch's own .npmrc, so it never runs on the runner itself.
  for (const line of CODE.split('\n').filter((text) => /\bnp[mx]\b/.test(text))) assert.match(line, /^\s+"\$NODE_IMAGE" npm ci --ignore-scripts/);
});

test('the dump reads only, names no address, and leaves private tables empty', () => {
  const args = dockerArguments({ image: 'x', directory: '/d', names: ['PGHOST', 'PGPASSWORD', 'PGOPTIONS'], user: '1:1' });
  assert.equal(args.includes('PGPASSWORD'), true);
  assert.equal(args.some((arg) => /PG\w+=/.test(arg)), false);
  assert.deepEqual(args.slice(args.indexOf('--log-driver'), args.indexOf('--log-driver') + 2), ['--log-driver', 'none']);
  assert.match(readFileSync(path.join(HERE, 'outer/dump.mjs'), 'utf8'), /default_transaction_read_only=on/);
  for (const table of ['dm_messages', 'push_subscriptions', 'forum_posts', 'player_feedback']) assert.ok(TABLES_WITHOUT_ROWS.includes(table));
  for (const table of ['dm_messages', 'email_events', 'email_log', '*backup*']) assert.ok(dumpArguments().includes(`--exclude-table-data=public.${table}`));
  // Each table whose rows are changed is rewritten, so the old text is not left in its file.
  const changed = [...readFileSync(path.join(HERE, 'outer/anonymise.sql'), 'utf8').matchAll(/^UPDATE public\.(\w+)/gm)].map(([, table]) => table);
  assert.deepEqual([...new Set(changed)].filter((table) => table !== 'app_config').sort(), [...CHANGED_TABLES].sort());
});

test('the copy has every schema the migrations make, without its rows', () => {
  const database = path.join(HERE, '../../database');
  const made = readdirSync(database).filter((name) => name.endsWith('.sql')).flatMap((name) =>
    [...readFileSync(path.join(database, name), 'utf8').matchAll(/^\s*CREATE SCHEMA (?:IF NOT EXISTS )?"?(\w+)/gim)].map(([, schema]) => schema));
  assert.ok(made.includes('cyclingzone_internal'));
  assert.deepEqual([...new Set(made)].filter((schema) => schema !== 'public').sort(), [...HELPER_SCHEMAS].sort());
  for (const schema of HELPER_SCHEMAS) {
    assert.ok(dumpArguments().includes(`--schema=${schema}`));
    assert.ok(dumpArguments().includes(`--exclude-table-data=${schema}.*`));
  }
});

test('an error the game has put in its own words still gets the number of the database error', async () => {
  const text = 'schema "cyclingzone_internal" does not exist';
  assert.equal(errorClass(new Error(`Could not consolidate season overflow: ${text}`)), 'S11');
  const answer = await rememberErrors(async () => Response.json({ code: '3F000', message: text }, { status: 400 }))('http://x');
  assert.equal((await answer.json()).code, '3F000'); // the game still gets the answer
  assert.equal(errorClass(new Error(`Could not consolidate season overflow: ${text}`)), 'S06');
  assert.equal(errorClass(new Error('something else')), 'S11');
  assert.equal(errorClass(Object.assign(new Error('x'), { code: 'training_calendar_invalid' })), 'S12');
});

test('every container has no log, and all but the positive control share the closed network', () => {
  const source = readFileSync(path.join(HERE, 'outer/run.mjs'), 'utf8');
  const starts = source.split("['run', ").slice(1).map((part) => part.slice(0, 700));
  assert.equal(starts.length, 5);
  for (const start of starts) assert.match(start, /'--log-driver',\s+'none'/);
  assert.equal([...source.matchAll(/network: 'bridge'/g)].length, 1);
  assert.match(source, /autovacuum: this\.dumpMounted \? 'off' : 'on'/);
  assert.doesNotMatch(source, /'--publish'|'-p'|network: 'host'|--privileged/);
});

test('the network proof fails on any opening, and on a test that proves nothing', () => {
  const open = { interfaces: 1, routes: 1, dnsName: true, https: true };
  const sealed = { interfaces: 0, routes: 0, dnsName: false, https: false, smtp: false, postgres: false, udp4: false, tcp6: false, udp6: false,
    hostGateway: false, metadata: false, localDatabase: true, localApi: true };
  const failed = (a, b) => judge(a, b).filter(({ verdict }) => verdict === 'fail').map(({ check }) => check);
  assert.deepEqual(failed(open, sealed), []);
  assert.deepEqual(failed({ ...open, https: false }, sealed), ['N01']);
  assert.deepEqual(failed(open, null), ['N02']);
  assert.deepEqual(failed(open, {}).length > 5, true);
  for (const way of ['dnsName', 'https', 'smtp', 'postgres', 'udp4', 'tcp6', 'udp6', 'hostGateway', 'metadata']) {
    assert.equal(failed(open, { ...sealed, [way]: true }).length, 1, way);
  }
  assert.equal(countDefaultRoutes('Iface\tDestination\neth0\t00000000\t010011AC', ''), 1);
  assert.equal(countDefaultRoutes('Iface\tDestination', `${'0'.repeat(32)} 00 ${'0'.repeat(32)} 00 0 ffffffff 1 0 00200200       lo`), 0);
});

test('steps from the tested branch are data: no shell, no paths, known checks only', () => {
  const names = readdirSync(path.join(HERE, 'inner'));
  for (const [name, steps] of Object.entries(PLAN.cases)) {
    for (const step of validateSteps([...(name === 'P0' ? [] : casesOf(name, PLAN).prepare), ...steps])) {
      if (step.op === 'node') assert.ok(names.includes(step.script), step.script);
    }
  }
  const node = { op: 'node', check: 'O01', script: 'a.mjs', args: [], timeoutS: 1 };
  assert.ok(validateSteps([node]));
  for (const bad of [{ op: 'shell' }, { script: '../outer/run.mjs' }, { args: ['a b'] }, { args: ['$(id)'] }, { check: 'Falsk' }, { timeoutS: 0 }, { exit: 2 }]) {
    assert.throws(() => validateSteps([{ ...node, ...bad }]));
  }
  assert.throws(() => validateSteps([{ op: 'fresh', check: 'O01', name: '../x' }]));
});

/** The real order of things with a made-up machine: `breaks` says which steps fail, and what crashes. */
function playGroup(run, { breaks = () => false, crash = () => false } = {}) {
  const log = [];
  const tool = Object.assign(Object.create(Rehearsal.prototype), {
    run, offset: 0, now: () => Date.parse('2026-12-26T16:00:00Z'), dirs: { snapshots: 's', kept: 'k', out: 'o', pg: 'p' },
    report(result) { log.push(formatLine(this.run, result) ?? 'INVALID'); },
    perform(step) { log.push(`do ${this.run} ${step.check}`); return !breaks(this.run, step); },
    collect() { if (crash('collect', this.run)) throw new Error('crash'); },
    copy(from, to) { log.push(`copy ${from.replaceAll('\\', '/')} ${to}`); },
    stop() { if (crash('stop', this.run)) throw new Error('crash'); log.push('stop'); },
    setOffset(seconds) { log.push(`clock ${Math.round(seconds)}`); }, start() { log.push('start'); },
  });
  tool.playCases(casesOf(run, PLAN));
  return { log, tool, of: (name) => log.filter((line) => line.startsWith(`${name}-`)) };
}

test('a group plays the steps of its cases unchanged, and every case but P0, RT and RS is in one group', () => {
  assert.deepEqual([...GROUPS.S1, ...GROUPS.S2].sort(), Object.keys(PLAN.cases).filter((name) => !['P0', 'RT', 'RS'].includes(name)).sort());
  for (const [group, names] of Object.entries(GROUPS).filter(([name]) => name !== SWITCHED_ON)) {
    assert.deepEqual(casesOf(group, PLAN), { prepare: PLAN.prepare, cases: names.map((name) => [name, PLAN.cases[name]]), reset: true });
  }
  assert.deepEqual(casesOf('K1', PLAN), { prepare: PLAN.prepare, cases: [['K1', PLAN.cases.K1]], reset: false });
  assert.deepEqual(/options: \[(.*)\]/.exec(CODE)[1].split(', '), [...RUNS]);
});

test('S3 plays every step of S1 and S2, with both switches on in every state it can begin from', () => {
  const whole = casesOf('S3', PLAN);
  assert.equal(SWITCHED_ON, 'S3');
  assert.deepEqual(whole.cases.map(([name]) => name), [...GROUPS.S1, ...GROUPS.S2]);
  assert.equal(whole.reset, true);
  // Nothing is lost: without the switches, S3 is S1 and S2.
  assert.deepEqual(whole.prepare.filter((step) => !PLAN.switchesOn.includes(step)), PLAN.prepare);
  const read = PLAN.switchesOn.at(-1);
  for (const [name, steps] of whole.cases) assert.deepEqual(steps.filter((step) => step.check !== read.check), [...PLAN.cases[name], ...PLAN.switchesProof], name);

  // Follow the two switches through the snapshots, as the copy does.
  const both = SWITCHES_ON;
  const isOn = (state) => both.every((key) => state[key] === 'on');
  const follow = (steps, state, saved) => {
    let used = false;
    for (const step of steps) {
      const [key, value] = ['key', 'value'].map((name) => (step.args ?? []).find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3));
      if (step.op === 'snapshot') saved[step.name] = { ...state };
      if (step.op === 'fresh') state = { ...saved[step.name] };
      if (step.script === 'switch.mjs' && key) state = { ...state, [key]: value };
      if (step.script === 'cutover.mjs' && /--expect=(published|resumed)/.test(step.args.join(' '))) used = isOn(state);
    }
    return { state, used };
  };
  const saved = {};
  follow(whole.prepare, {}, saved);
  assert.deepEqual(Object.keys(saved), ['raw', 'base']);
  assert.ok(Object.values(saved).every(isOn));
  for (const [name, steps] of whole.cases) {
    const end = follow(steps, saved.base, { ...saved });
    assert.ok(isOn(end.state) && end.used, name);
  }
  // Both are read right before every cutover, but for the one in G11 that shows the game without gradual aging. (G12's own is in auctions.mjs.)
  const unread = whole.cases.flatMap(([name, steps]) => steps.flatMap((step, at) =>
    step.script === 'cutover.mjs' && !/--expect=(not-due|busy|again)/.test(step.args[0]) && steps[at - 1]?.check !== read.check ? [`${name}-${step.check}`] : []));
  assert.deepEqual(unread, ['G11-P10']);
  // One failed reading in G6 is red, and the stops after it are still tried.
  const red = playGroup('S3', { breaks: (run, step) => run === 'G6' && step.check === read.check && step.goOn });
  assert.ok(red.of('G6').some((line) => line.startsWith(`G6-${read.check} | ikke bestået`)));
  assert.ok(red.of('G6').some((line) => line.startsWith('G6-P17 | bestået')));
  // Only the two cases that compare with a switch off turn one off.
  const off = whole.cases.filter(([, steps]) => steps.some((step) => both.includes(step.args?.[0]?.slice(6)) && step.args[1] === '--value=off')).map(([name]) => name);
  assert.deepEqual(off, ['G12', 'G11']);
});

test('S3 sees each switch on its own when it is off, with the readers the game uses', async () => {
  // The list the step itself reads with: a switch taken out of it would be off without anybody seeing it.
  const readers = await readersOf(new URL('../../backend/lib', import.meta.url).href);
  assert.deepEqual(readers, [isAuctionsCrossSeasonOn, isGradualAgingOn]);
  assert.match(readFileSync(path.join(HERE, 'inner/switch.mjs'), 'utf8'), /await confirm\(\{ part, game, readers: await readersOf\(/);
  const game = (values) => ({ from: () => ({ select: () => ({ eq: (column, key) => ({ maybeSingle: async () => ({ data: key in values ? { value: values[key] } : null, error: null }) }) }) }) });
  const on = Object.fromEntries(SWITCHES_ON.map((key) => [key, 'on']));
  assert.equal(await countOff(game(on), readers), 0);
  for (const key of SWITCHES_ON) for (const value of ['off', 'beta', null]) assert.equal(await countOff(game({ ...on, [key]: value }), readers), 1, `${key} ${value}`);
  assert.equal(await countOff(game({}), readers), 2);

  // Off, or on but not used by the cutover: the number is reported, and the step itself fails.
  const tried = async (part, values, unused) => {
    const seen = [];
    const db = { count: async (sql) => { assert.equal(sql, NOT_USED); return unused; } };
    const failed = await confirm({ part, game: game(values), readers, db, report: (...line) => seen.push(line) }).then(() => false, () => true);
    return [seen, failed];
  };
  assert.deepEqual(await tried('on', on, 2), [[['X02', 0]], false]);
  assert.deepEqual(await tried('used', on, 0), [[['X02', 0], ['X03', 0]], false]);
  for (const key of SWITCHES_ON) {
    assert.deepEqual(await tried('on', { ...on, [key]: 'off' }, 0), [[['X02', 1]], true], key);
    assert.deepEqual(await tried('used', { ...on, [key]: 'off' }, 0), [[['X02', 1], ['X03', 0]], true], key);
  }
  for (const unused of [1, 2]) assert.deepEqual(await tried('used', on, unused), [[['X02', 0], ['X03', unused]], true]);
  assert.match(NOT_USED, /NOT EXISTS \(SELECT 1 FROM season_auction_pauses_8875 [^+]*\+ \(NOT EXISTS \(SELECT 1 FROM rider_aging_plan /);
});

test('S3 tries nothing when the switches are not on, and is red when a cutover did not use them', () => {
  const off = playGroup('S3', { breaks: (run, step) => run === 'S3' && step.check === 'W03' });
  assert.ok(off.log.some((line) => line.startsWith('S3-W03 | ikke bestået')));
  for (const name of GROUPS.S3) assert.ok(off.of(name).length > 0 && off.of(name).every((line) => line.includes('| ikke prøvet |')), name);
  const unused = playGroup('S3', { breaks: (run, step) => run === 'G6' && step.check === 'W04' });
  assert.deepEqual(unused.log.filter((line) => line.includes('ikke bestået')), ['G6-W04 | ikke bestået | 1 brud | 0 s']);
  const green = playGroup('S3');
  assert.equal(green.log.includes('INVALID'), false);
  assert.equal(green.log.some((line) => line.includes('ikke bestået')), false);
  for (const name of GROUPS.S3) assert.equal(green.of(name).filter((line) => line.startsWith(`${name}-W04 | bestået`)).length, 1);
});

test('every case in a group begins at the same clean start: database, snapshots, files and clock', () => {
  const { log } = playGroup('S1');
  const start = ['stop', 'copy k/snapshots s', 'copy k/out o', 'copy s/base p', 'clock 0', 'start'];
  for (const name of GROUPS.S1) {
    const first = log.findIndex((line) => line.startsWith(`do ${name} `));
    assert.deepEqual(log.slice(first - start.length, first).map((line) => line.replaceAll('\\', '/')), start, name);
  }
  // Kept once, after the preparation and before the first case.
  const kept = log.findIndex((line) => line.startsWith('copy s '));
  assert.ok(kept > log.findIndex((line) => line === 'do S1 O06') && kept < log.findIndex((line) => line.startsWith('do G12 ')));
  assert.equal(log.filter((line) => line.startsWith('copy s ')).length, 1);
});

test('a red case does not stop the others, and each result is under its own case', () => {
  const [first, ...others] = GROUPS.S1;
  const whole = playGroup('S1');
  const red = playGroup('S1', { breaks: (run, step) => run === first && step.check === 'O11' });
  assert.equal(red.of(first).filter((line) => line.includes('| ikke bestået |')).length, 1);
  assert.ok(red.of(first).at(-1).includes('ikke prøvet'));
  for (const name of others) assert.deepEqual(red.of(name), whole.of(name), name);
  for (const name of GROUPS.S1) assert.equal(red.of(name).length, PLAN.cases[name].length, name);
  assert.equal(red.log.includes('INVALID'), false);
  // The tool crashing in one case, or on the way to it, is red there and nowhere else.
  for (const where of ['collect', 'stop']) {
    const crashed = playGroup('S1', { crash: (at, run) => at === where && run === 'G11' });
    assert.ok(crashed.of('G11').some((line) => line.startsWith('G11-X49 | ikke bestået')), where);
    for (const name of ['G12', 'G10', 'G5', 'G8']) assert.deepEqual(crashed.of(name), whole.of(name), `${where} ${name}`);
    assert.equal(crashed.tool.run, 'S1');
  }
});

test('without a clean start no case is tried', () => {
  const { log, of } = playGroup('S2', { breaks: (run, step) => run === 'S2' && step.check === 'O05' });
  for (const name of GROUPS.S2) {
    assert.equal(of(name).length, PLAN.cases[name].length);
    assert.ok(of(name).every((line) => line.includes('| ikke prøvet |')), name);
    assert.equal(log.some((line) => line.startsWith(`do ${name} `)), false);
  }
});

test('P0 plays its steps twice from the clean start, and leaves a mess in between', () => {
  const { prepare, cases, reset } = casesOf('P0', PLAN);
  assert.deepEqual([...prepare, ...cases[0][1]], PLAN.cases.P0);
  assert.deepEqual(prepare.at(-1), { op: 'snapshot', check: 'O03', name: 'base' });
  assert.deepEqual([cases.length, reset, cases[1][1]], [2, true, cases[0][1]]);
  assert.deepEqual(cases[0][1].slice(-3).map(({ op }) => op), ['node', 'snapshot', 'clock']);
});

test('refs are plain branch names or full SHAs', () => {
  assert.deepEqual(parseRefs('feat/9704-x, f993b38e4bf209a56695e522cc2f60c309c85e4d'), ['feat/9704-x', 'f993b38e4bf209a56695e522cc2f60c309c85e4d']);
  assert.deepEqual(parseRefs(''), []);
  for (const bad of ['--upload-pack=x', 'a..b', '$(id)', 'a;b', '-x']) assert.throws(() => parseRefs(bad));
});

test('migrations and owners are found as production does it', () => {
  assert.deepEqual(pendingMigrations(['2026-12-22-b.sql', '2026-12-01-a.sql', '2027-01-01-x.sql', 'schema.sql', 'README.md', '2026-12-22-B.sql'], ['database/2026-12-01-a.sql']),
    ['database/2026-12-22-B.sql', 'database/2026-12-22-b.sql', 'database/2027-01-01-x.sql']);
  assert.deepEqual(authUserColumns('ALTER TABLE ONLY public.users\n    ADD CONSTRAINT users_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;'),
    [{ table: 'users', column: 'id' }]);
});

test('the scenarios are what make-scenarios.mjs writes, and only start scripts that exist', () => {
  assert.equal(readFileSync(path.join(HERE, 'inner/scenarios.json'), 'utf8').replaceAll('\r\n', '\n'), scenarioText());
  const scripts = readdirSync(path.join(HERE, 'inner'));
  for (const step of [...PLAN.prepare, ...Object.values(PLAN.prepares).flat(), ...PLAN.switchesOn, ...PLAN.switchesProof, ...Object.values(PLAN.cases).flat()]) if (step.op === 'node') assert.ok(scripts.includes(step.script), step.script);
  // A stop that is not expected to end the process would look like a pass.
  for (const step of Object.values(PLAN.cases).flat()) assert.equal((step.args ?? []).some((arg) => arg.startsWith('--kill=')), step.exit === 137);
});

test('G6B and G11 stop in the middle of the aging, and prove that they did', () => {
  for (const name of ['G6B', 'G11']) {
    const steps = PLAN.cases[name].map((step) => (step.args ?? []).join(' '));
    const [stop, middle, more] = [/--kill=middle:fatigue/, /^--part=middle$/, /^--part=more$/].map((wanted) => steps.findIndex((step) => wanted.test(step)));
    assert.ok(stop > 0 && middle > stop && more > middle, name);
    assert.ok(steps.slice(middle, more).some((step) => step.includes('--expect=resumed')), name);
  }
});

test('the count after the cutover has its copy from before it, also when the aging was stopped on the way', () => {
  for (const [name, opened] of [['G11', '--expect=resumed'], ['G12', '--expect=published']]) {
    const steps = PLAN.cases[name].map((step) => `${step.op} ${step.script ?? ''} ${(step.args ?? []).join(' ')}`);
    const [before, after] = ['before', 'after'].map((part) => steps.indexOf(`node count.mjs --part=${part}`));
    const between = steps.slice(before + 1, after);
    assert.ok(before > 0 && after > before && between.some((step) => step.includes(opened)), name);
    // Another fresh copy in between would count one cutover against the riders of another.
    assert.equal(between.some((step) => step.startsWith('fresh')), false, name);
    assert.match(steps.slice(0, before).findLast((step) => /^fresh|cutover\.mjs/.test(step)), /^fresh/, name);
  }
});

test('the count fails on anything missing, on nobody counted, and on riders of a closed team it did not see', () => {
  const none = { missingMessages: [], duplicateMessages: 0, missingPoints: [], neverAged: [], leftWithClosedTeam: [], aged: 9, retired: 2, perTeam: [{}] };
  const before = [{ willAge: true }, { willAge: false }];
  const clean = { R01: 0, R02: 0, R03: 0, R05: 0, I10: null, I11: 0 };
  assert.deepEqual(verdicts(none, 0, 0, before), clean);
  assert.deepEqual(verdicts({ ...none, leftWithClosedTeam: [1, 2] }, 0, 2, before), { ...clean, I10: 0 });
  assert.deepEqual(verdicts({ ...none, neverAged: [1, 2] }, 1, 2, before), { ...clean, R05: 2, I10: 2, I11: 1 });
  assert.deepEqual(verdicts({ ...none, missingMessages: [1], duplicateMessages: 3, missingPoints: [1, 2] }, 1, 0, before), { ...clean, R01: 1, R02: 3, R03: 2, I11: 1 });
  for (const empty of [{ aged: 0 }, { retired: 0 }, { perTeam: [] }]) assert.equal(verdicts({ ...none, ...empty }, 0, 0, before).I11, 1);
  assert.equal(verdicts(none, 2, 0, before).I11, 1);
  // A copy where nobody was due to age makes R05 zero whatever happened.
  for (const riders of [[], [{ willAge: false }]]) assert.equal(verdicts(none, 0, 0, riders).I11, 1);
  assert.equal(JSON.stringify(withoutNames({ season: 7, teams: [{ name: 'Hold' }], riders: [{ id: 'a', name: 'Rytter', teamId: 't' }] })).includes('name'), false);
});

test('after a stop in the middle of the aging, only the riders from before it may lack history and notice', () => {
  const stop = { aged: ['a', 'b', 'c'], told: 1 };
  const same = { extra: 0, missing: 0 };
  const lacks = (missing, extra = 0) => ({ extra, missing });
  assert.equal(otherReasons({ M12: lacks(1), M20: lacks(3) }, stop), 0);
  assert.equal(otherReasons({ M12: same, M20: same }, stop), 0); // the game no longer loses them
  assert.equal(otherReasons({ M12: lacks(1), M20: lacks(4) }, stop), 1);
  assert.equal(otherReasons({ M12: lacks(0, 1), M20: lacks(2) }, stop), 2);
  // Three known and four new riders were aged before the stop: all seven lack their history.
  const whole = { 'h:a': 1, 'h:b': 1, 'h:c': 1, 'h:d': 1, 'h:new': 9 };
  assert.equal(otherReasons({ M12: same, M20: differences({ 'h:d': 1, 'h:new': 5 }, whole) }, { aged: Array(7).fill('x'), told: 0 }), 0);
  // Two notices are missing and two others are sent twice: M12 shows 2, as expected, but it is not the known reason.
  const notices = [{ 'n:c': 2, 'n:d': 2 }, { 'n:a': 1, 'n:b': 1, 'n:c': 1, 'n:d': 1 }];
  assert.equal(countDifferences(...notices), 2);
  assert.equal(otherReasons({ M12: differences(...notices), M20: same }, { aged: [], told: 2 }), 1);
});

test('every control has a public number, and the planted breaches belong to controls', () => {
  for (const check of Object.keys(CONTROLS)) assert.ok(isValidResult({ check, verdict: 'pass', violations: 0, seconds: 0 }), check);
  for (const check of Object.keys(PLANTS)) assert.ok(Object.hasOwn(CONTROLS, check), check);
});

test('two outcomes are compared row for row: a changed row, a missing row and a doubled row all count', () => {
  assert.equal(countDifferences({ a: 1, b: 2 }, { a: 1, b: 2 }), 0);
  assert.equal(countDifferences({ a: 1, b: 1 }, { a: 1, c: 1 }), 1);
  assert.equal(countDifferences({ a: 1 }, { a: 1, b: 1 }), 1);
  assert.equal(countDifferences({ a: 2 }, { a: 1 }), 1);
  // New riders have random ids in two cutovers, but not in two runs of races from the same opened season.
  assert.match(comparable('season', 'rider_condition', ['rider_id']), /t\.rider_id IN \(SELECT id FROM rehearsal\.riders_before\)/);
  assert.match(comparable('training', 'teams', ['id']), /rehearsal\.teams_before/);
  assert.equal(comparable('races', 'rider_condition', ['rider_id']), 'true');
  // A new rider retires by his random id: then he has a wear row and no plan. Known riders are still compared
  // row for row in both tables, and a new rider who aged must be in one of them.
  assert.deepEqual(withoutChance({ 'rider_wear:new': 5, 'rider_wear:a1': 1, 'rider_aging_plan:new': 9, 'rider_aging_plan:b2': 2, 'rider_condition:new': 3, 'riders:new': 4 }),
    { 'rider_wear:a1': 1, 'rider_aging_plan:b2': 2, 'rider_condition:new': 3, 'riders:new': 4 });
  assert.match(NEW_AGED, /count\(DISTINCT a\.rider_id\).*rider_wear UNION ALL SELECT rider_id FROM rider_aging_plan/);
});

test('the tested code cannot fill the log: known numbers once per step, small counts, time only as time', () => {
  const line = (check, more = {}) => JSON.stringify({ check, verdict: 'pass', violations: 0, seconds: 0, ...more });
  assert.deepEqual(readResults([line('A01', { seconds: 77 }), line('A01'), line('T01', { seconds: 77 }), line('A02', { violations: 10_000 }), line('W01'), line('N01'), line('A49'), 'x']),
    { shown: [{ check: 'A01', verdict: 'pass', violations: 0, seconds: 0 }, { check: 'T01', verdict: 'pass', violations: 0, seconds: 77 }], rejected: 6 });
});

test('every number the case scripts report gets through, and time only where time is the answer', () => {
  const inner = path.join(HERE, 'inner');
  const numbers = new Set(readdirSync(inner).filter((name) => name.endsWith('.mjs') && name !== 'p0.mjs')
    .flatMap((name) => [...readFileSync(path.join(inner, name), 'utf8').replace(/\/\/ .*$|\/\*[^]*?\*\//gm, '').matchAll(/['"\s]([A-Z]\d\d)\b(?=['":])/g)].map(([, check]) => check)));
  for (const check of ['A01', 'B15', 'H02', 'J01', 'J04', 'J09', 'J15', 'J17', 'K22', 'M30', 'M35', 'T11', 'T14']) assert.ok(numbers.has(check), check);
  for (const check of numbers) {
    const { shown, rejected } = readResults([JSON.stringify({ check, verdict: 'pass', violations: 0, seconds: 7 })]);
    assert.equal(rejected, 0, check);
    assert.equal(shown[0].seconds, /^T|^J0[4-9]|^J1[45]/.test(check) ? 7 : 0, check);
  }
});

test('the leak proof reads what the log was given, and an empty log proves nothing', () => {
  const line = 'P0-A01 | bestået | 0 brud | 1 s\n';
  assert.equal(countPlanted(line), 0);
  assert.equal(countPlanted(''), 1);
  for (const value of ['PLANTET-9302 Falsk Rytter', '9302feed-0000-4000-8000-00000009302a', '987654321', 'hemmeligt ord']) assert.ok(countPlanted(`${line}${value}`) > 0, value);
});

test('two branches that changed the same test file can be rehearsed together, two that changed the same code cannot', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'merge-refs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source');
  const git = (...args) => {
    const { status, stderr } = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=', ...args], { encoding: 'utf8' });
    assert.equal(status, 0, stderr);
  };
  git('init', '-q', '-b', 'main', source);
  const commit = (files) => {
    for (const [name, text] of Object.entries(files)) {
      if (text === null) rmSync(path.join(source, name)); else writeFileSync(path.join(source, name), text);
    }
    git('-C', source, 'add', '.');
    git('-C', source, 'commit', '-qm', 'x');
  };
  commit({ 'a.test.js': 'main', 'a.js': 'main' });
  const branches = {
    one: { 'a.test.js': 'one', 'one.js': '1' },
    two: { 'a.test.js': 'two', 'two.js': '2' },
    three: { 'a.js': 'three' },
    four: { 'a.js': 'four', 'a.test.js': 'four' },
    five: { 'a.test.js': null, 'five.js': '5' },
  };
  for (const [name, files] of Object.entries(branches)) {
    git('-C', source, 'checkout', '-q', '-b', name, 'main');
    commit(files);
    git('-C', source, 'update-ref', `refs/remotes/origin/${name}`, 'HEAD');
  }
  git('-C', source, 'checkout', '-q', 'main');
  const merge = (refs, target) => spawnSync(process.execPath, [path.join(HERE, 'outer/merge-refs.mjs'), source, path.join(root, target)], { encoding: 'utf8', env: { ...process.env, REFS: refs } });
  const both = merge('one two', 'both');
  assert.equal(both.status, 0, both.stderr);
  assert.deepEqual(['a.test.js', 'one.js', 'two.js'].map((name) => readFileSync(path.join(root, 'both', name), 'utf8')), ['one', '1', '2']);
  // One of them deleted the test file: what the first in the list has stays, also when that is no file.
  for (const [refs, target, files] of [['one five', 'kept', ['a.js', 'a.test.js', 'five.js', 'one.js']], ['five one', 'deleted', ['a.js', 'five.js', 'one.js']]]) {
    const merged = merge(refs, target);
    assert.equal(merged.status, 0, merged.stderr);
    assert.deepEqual(readdirSync(path.join(root, target)).filter((name) => name !== '.git').sort(), files);
  }
  const code = merge('one three four', 'code');
  assert.equal(code.status, 1);
  assert.match(code.stderr, /git merge failed/);
});

test('G8: only a rider who rested by the fatigue rule may lack his marks after an early press', () => {
  const early = ['t1', 't2', 't3'];
  // Two riders on each early team, one on a team that did not press, and the count of new riders.
  const night = (marks, { form = 'before', ...riderA } = {}) => {
    const riders = [...early.flatMap((team) => [[`${team}a`, team], [`${team}b`, team]]), ['x', 't4']].map(([id, team_id]) => ({ id, team_id, both_times: true, rested_by_rule: false, print: 'same' }));
    const news = { id: 'new', team_id: null, both_times: false, rested_by_rule: false, print: '0' };
    const table = (change) => [...riders.map((rider) => ({ ...rider, ...change(rider) })), news];
    return { M20: table(() => ({})), M21: table(({ team_id }) => (early.includes(team_id) ? { print: form } : {})), M22: table(({ id }) => (id in marks ? { print: marks[id], ...riderA } : {})) };
  };
  const alone = night({});
  const M22 = (...pressed) => countOutsideRule(alone, night(pressed[0], { form: 'after', ...pressed[1] }), early).M22;
  assert.equal(M22({}), 0);
  assert.equal(M22({ t1a: null }), 1); // no marks, and no receipt that says why
  assert.equal(M22({ t1a: null }, { rested_by_rule: true }), 0);
  assert.equal(M22({ x: null }, { rested_by_rule: true }), 1); // his team did not press before the reset
  assert.equal(M22({ t1a: null, t1b: null }, { rested_by_rule: true }), 1); // a whole team without marks is no proof
  // The other way round: marks after the press and none in the night is never the rule.
  assert.equal(countOutsideRule(night({ t1a: null }), night({}, { form: 'after' }), early).M22, 1);
  assert.equal(countOutsideRule(night({ t1a: null }), night({ t1a: 'same' }, { form: 'after', rested_by_rule: true }), early).M22, 1);
  // Only the marks: abilities on one side only still count.
  const pressed = night({}, { form: 'after' });
  pressed.M20[0] = { ...pressed.M20[0], print: null, rested_by_rule: true };
  assert.equal(countOutsideRule(alone, pressed, early).M20, 1);
});

test('G8: a team with riders entered in a race without a start list must wait, also after it moved division', () => {
  // The rule asks who is entered in the race, not which division the team is in now.
  assert.match(NIGHT_TEAMS, /missing_start_lists x JOIN race_entries n ON n\.race_id = x\.race_id JOIN riders r ON r\.id = n\.rider_id AND r\.team_id = n\.team_id\s+WHERE n\.team_id = m\.id AND NOT r\.is_retired AND NOT EXISTS \([^)]*\)\)\s+OR m\.assistant_autopick_enabled/);
  const passes = (part, status, team = {}) => NIGHT_DEMANDS[part]({ has_riders: true, must_wait: true, only_that_reason: true, status, ...team });
  // It fails when the team did not wait, and when it has no work at all.
  for (const status of ['complete', 'needs_reconciliation', null]) assert.equal(passes('waiting', status), false, String(status));
  for (const status of ['pending', 'partial']) assert.equal(passes('waiting', status), true);
  // After the deadline it is trained, and it is looked at for that reason alone.
  assert.equal(passes('late', 'pending'), false);
  assert.equal(passes('review', 'complete'), false);
  assert.equal(passes('review', 'needs_reconciliation', { only_that_reason: false }), false);
  assert.equal(passes('review', 'needs_reconciliation'), true);
  // A team that has nobody to wait for may not wait.
  assert.equal(passes('waiting', 'pending', { must_wait: false }), false);
});
