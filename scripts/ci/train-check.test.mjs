import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ciOutput, coverage, findBase, parseMode, parseProof, prepare, proofMessage, queueArgs, restore, shadow, shadowLine, verify } from './train-check.mjs';

// #8505: een faelles hovedkontrol pr. merge-tog. En lille efterligning af GitHub, saa hele
// forloebet (groent, roedt, afbrudt, manglende) proeves mod den samme tilstand.

const sha = (c) => c.repeat(40);
const [BASE, A, B, C] = ['0', 'a', 'b', 'c'].map(sha);
const order = [BASE, A, B, C];
const repo = 'fixture/repo';

function github({ mode = 'on', runs = {}, files = [], relation, proofBase = BASE, proof, marketingBuilt = false, broken = () => false } = {}) {
  const state = order.filter((s) => runs[s] !== undefined).map((s) => ({
    id: order.indexOf(s) + 1, head_sha: s, head_commit: { message: runs[s].message ?? 'fix: x' },
    status: runs[s].status ?? 'completed', conclusion: runs[s].conclusion ?? null,
  })).reverse();
  const calls = [];
  const gh = async (path) => {
    if (broken(path)) throw new Error('HTTP 502');
    let m;
    if (/\/workflows\/ci\.yml\/runs\?/.test(path)) return { workflow_runs: state.filter((r) => !path.includes('status=success') || r.conclusion === 'success').map((r) => ({ ...r })) };
    if ((m = /\/contents\/.*\?ref=(\w+)$/.exec(path))) return { content: Buffer.from(JSON.stringify({ mode: typeof mode === 'function' ? mode(m[1]) : mode })).toString('base64') };
    if ((m = /\/compare\/(\w+)\.\.\.(\w+)$/.exec(path))) {
      const [from, to] = [order.indexOf(m[1]), order.indexOf(m[2])];
      if (relation && to === order.indexOf(A)) return { status: relation, files };
      return { status: from < to ? 'ahead' : from === to ? 'identical' : 'behind', files };
    }
    if ((m = /\/runs\/(\d+)\/jobs/.exec(path))) return { jobs: [
      { id: 900 + Number(m[1]), check_run_url: `https://api.github.com/repos/o/r/check-runs/${100 + Number(m[1])}`, name: 'marketing-changes', conclusion: 'success', started_at: '2026-12-22T10:00:00Z', completed_at: '2026-12-22T10:50:00Z' },
      { id: 200, name: 'marketing-lint-build', conclusion: marketingBuilt ? 'success' : 'skipped', started_at: null, completed_at: null },
    ] };
    if ((m = /\/check-runs\/(\d+)\/annotations$/.exec(path))) return [{ title: 'andet', message: 'x' }, ...(proof === null ? [] : [{ title: 'train-check', message: (typeof proof === 'function' ? proof(order[Number(m[1]) - 101]) : proof) ?? `mode=${mode} base=${proofBase} marketing=false ts=ok` }])];
    throw new Error(`uventet opslag ${path}`);
  };
  const post = async (path) => {
    calls.push(path.replace(`repos/${repo}/actions/runs/`, ''));
    const [, id, action] = /runs\/(\d+)\/(cancel|rerun)$/.exec(path);
    const run = state.find((r) => r.id === Number(id));
    if (action === 'cancel') Object.assign(run, { status: 'completed', conclusion: 'cancelled' });
    else Object.assign(run, { status: 'queued', conclusion: null });
  };
  return { gh, post, repo, calls, pause: async () => {} };
}
const shas = [A, B, C];
const ok = { conclusion: 'success' };
const red = { conclusion: 'failure' };
const cancelled = { conclusion: 'cancelled' };
const running = { status: 'in_progress' };

test('kontakten: kun "on" og "shadow" goer noget, og filen i repoet er gyldig', () => {
  assert.equal(parseMode('{"mode":"on"}'), 'on');
  for (const bad of ['', '{', '{}', 'null', '{"mode":"ON"}', '{"mode":true}']) assert.equal(parseMode(bad), 'off');
  // Alle tre vaerdier er lovlige, saa kontakten kan slukkes ved kun at rette filen.
  assert.ok(['off', 'shadow', 'on'].includes(JSON.parse(readFileSync(new URL('./train-check.json', import.meta.url), 'utf8')).mode));
});

test('ci: aendringer vurderes siden sidste groenne main, ikke kun for det sidste commit', async () => {
  const files = [{ filename: 'marketing/a.astro', status: 'modified' }, { filename: 'frontend/src/ny.js', status: 'added' }];
  const result = await coverage({ ...github({ runs: { [BASE]: ok, [A]: running, [B]: red }, files }), sha: C, before: B, mode: 'on' });
  assert.deepEqual(result, { mode: 'on', base: BASE, marketing: true, offenders: ['frontend/src/ny.js'] });
  assert.deepEqual(parseProof(proofMessage(result)), { mode: 'on', base: BASE, marketing: true, ts: 'red' });
  const moved = await coverage({ ...github({ runs: { [BASE]: ok }, files: [{ filename: 'frontend/b.js', previous_filename: 'frontend/a.js', status: 'renamed' }] }), sha: C, before: B, mode: 'on' });
  assert.deepEqual(moved.offenders, [], 'en flyttet JS-fil er ikke ny');
});

test('ci: et usikkert udgangspunkt bygger marketing og lover kun det enkelte commit', async () => {
  const own = { mode: 'on', base: B, marketing: true, offenders: [] };
  const run = (opts) => coverage({ ...github(opts), sha: C, before: B, mode: 'on' });
  assert.deepEqual(await run({ runs: {} }), own, 'ingen groen koersel');
  assert.deepEqual(await run({ runs: { [BASE]: ok }, files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}`, status: 'modified' })) }), own, 'afkortet filliste');
  assert.deepEqual(await run({ runs: { [BASE]: ok }, proof: `mode=shadow base=${BASE} marketing=false ts=ok` }), own, 'udgangspunktet koerte med den gamle regel');
  assert.deepEqual(await run({ runs: { [BASE]: { ...ok, message: 'chore(patch-notes): nummerer 1 ventende patch note (7.1)' } } }), own, 'nummerering er ikke en fuld kontrol');
  assert.equal((await findBase({ ...github({ runs: { [BASE]: ok, [C]: ok } }), sha: B })).sha, BASE, 'en nyere koersel springes over');
});

test('ci: en groen koersel uden bevis bliver aldrig udgangspunkt', async () => {
  // A og B blev afbrudt, og B's efterfoelger blev groen uden bevis; koeen naaede aldrig at genoprette.
  const hub = github({ runs: { [BASE]: ok, [A]: cancelled, [B]: ok }, proof: (s) => (s === BASE ? `mode=on base=${BASE} marketing=false ts=ok` : 'intet'), files: [{ filename: 'marketing/x', status: 'modified' }] });
  assert.deepEqual(await coverage({ ...hub, sha: C, before: B, mode: 'on' }), { mode: 'on', base: BASE, marketing: true, offenders: [] });
});

test('ci: soegningen efter bevis stopper efter fire groenne koersler', async () => {
  let proofs = 0;
  const runs = Array.from({ length: 10 }, (_, i) => ({ id: i, head_sha: String(i).repeat(40), conclusion: 'success', head_commit: { message: 'x' } }));
  const gh = async (path) => {
    if (path.includes('/compare/')) return { status: 'ahead', files: [] };
    if (path.includes('/jobs')) return { jobs: [{ id: 1, name: 'marketing-changes' }] };
    if (path.endsWith('/annotations')) { proofs += 1; return []; }
    return { workflow_runs: runs };
  };
  assert.equal(await findBase({ gh, repo, sha: C, requireOn: true }), null);
  assert.equal(proofs, 4);
});

test('ci: trinnets output og koeens argumenter', () => {
  assert.equal(ciOutput({ mode: 'on', base: BASE, marketing: false, offenders: [] }), 'mode=on\nmarketing=false\nts=ok\n');
  assert.equal(ciOutput({ mode: 'shadow', base: BASE, marketing: true, offenders: ['x.js'] }), 'mode=shadow\nmarketing=true\nts=red\n');
  assert.deepEqual(queueArgs(['--repo', repo, '--shas', `${A},${B}`, '--current', 'groen', '--solo']), { repo, shas: [A, B], current: 'groen', solo: true });
  assert.equal(queueArgs(['--repo', repo, '--shas', A]).solo, false);
  for (const bad of [[], ['--repo', repo], ['--shas', A], ['--repo', repo, '--shas', 'abc']]) assert.throws(() => queueArgs(bad));
});

test('groent tog: mellemliggende koersler afbrydes, og een koersel godkender toget', async () => {
  const hub = github({ runs: { [A]: running, [B]: { status: 'queued' }, [C]: running } });
  assert.deepEqual(await prepare({ ...hub, shas }), { shared: true, cancelled: 2 });
  assert.deepEqual(hub.calls, ['2/cancel', '3/cancel'], 'sidste SHA roeres aldrig');
  const done = github({ runs: { [A]: cancelled, [B]: cancelled, [C]: ok } });
  assert.deepEqual(await verify({ ...done, shas }), { green: true, base: BASE });
  assert.deepEqual(done.calls, []);
});

test('intet afbrydes uden kontakt, uden sidste koersel eller for et enkelt merge', async () => {
  for (const [opts, list] of [[{ mode: 'shadow' }, shas], [{ mode: 'off' }, shas], [{ runs: { [A]: running, [B]: running } }, shas], [{}, [C]]]) {
    const hub = github({ runs: { [A]: running, [B]: running, [C]: running }, ...opts });
    assert.equal((await prepare({ ...hub, shas: list })).shared, false);
    assert.deepEqual(hub.calls, []);
  }
});

test('roed, afbrudt eller manglende faelles koersel starter de afbrudte koersler igen', async () => {
  for (const last of [red, cancelled, running, undefined]) {
    const hub = github({ runs: { [A]: cancelled, [B]: cancelled, ...(last && { [C]: last }) } });
    const result = await verify({ ...hub, shas });
    assert.equal(result.green, false);
    assert.equal(result.restarted, 2);
    assert.deepEqual(hub.calls, ['2/rerun', '3/rerun']);
  }
});

test('groen koersel uden bevis for hele toget godkender intet', async () => {
  for (const opts of [{ proof: null }, { proofBase: A }, { proofBase: B }, { relation: 'identical' }, { relation: 'behind' }, { relation: 'diverged' }, { proof: `mode=on base=${BASE} marketing=true ts=ok` }, { proof: `mode=shadow base=${BASE} marketing=false ts=ok` }, { proof: `mode=on base=${BASE} marketing=false ts=red` }, { proof: 'vroevl' }, { broken: (p) => p.includes('/annotations') }]) {
    const hub = github({ runs: { [A]: cancelled, [B]: cancelled, [C]: ok }, ...opts });
    assert.equal((await verify({ ...hub, shas })).green, false, JSON.stringify(opts));
    assert.deepEqual(hub.calls, ['2/rerun', '3/rerun']);
  }
});

test('et roedt commit i toget bliver aldrig overset, selv om det sidste er groent', async () => {
  for (const conclusion of ['failure', 'timed_out', 'startup_failure', 'action_required']) {
    const hub = github({ runs: { [A]: { conclusion }, [B]: cancelled, [C]: ok } });
    const result = await verify({ ...hub, shas });
    assert.equal(result.green, false, conclusion);
    assert.match(result.reason, /roedt/);
    assert.deepEqual(hub.calls, ['3/rerun'], 'kun den afbrudte koersel startes igen');
  }
  const built = await verify({ ...github({ runs: { [A]: cancelled, [B]: cancelled, [C]: ok }, proof: `mode=on base=${BASE} marketing=true ts=ok`, marketingBuilt: true }), shas });
  assert.equal(built.green, true, 'marketing er bygget, naar beviset kraever det');
});

test('et tidligere commit, der naaede at blive groent, er et led i beviset', async () => {
  const chain = (mode, first = BASE) => (s) => `mode=${mode} base=${s === C ? B : s === B ? A : first} marketing=false ts=ok`;
  const runs = { [A]: ok, [B]: ok, [C]: ok };
  assert.deepEqual(await verify({ ...github({ runs, proof: chain('on') }), shas }), { green: true, base: BASE });
  assert.equal((await shadow({ ...github({ mode: 'shadow', runs, proof: chain('shadow') }), shas, current: 'groen' })).verdict, 'groen');
  for (const opts of [{ runs: { ...runs, [B]: cancelled }, proof: chain('on') }, { runs: { ...runs, [A]: red }, proof: chain('on') }, { runs, proof: chain('on', A) }, { runs, proof: (s) => (s === A ? 'ulaeselig' : chain('on')(s)) }]) {
    assert.equal((await verify({ ...github(opts), shas })).green, false);
  }
});

test('restore venter paa en koersel under afbrydelse og roerer intet i skygge', async () => {
  const hub = github({ runs: { [A]: running, [B]: ok, [C]: red } });
  let pauses = 0;
  const pause = async () => { if (++pauses === 2) await hub.post(`repos/${repo}/actions/runs/2/cancel`); };
  assert.deepEqual(await restore({ ...hub, shas, pause }), { restarted: 1 });
  assert.deepEqual(hub.calls, ['2/cancel', '2/rerun']);
  const slow = github({ runs: { [A]: running, [B]: ok, [C]: red } });
  let waited = 0;
  const slowPause = async () => { if (++waited === 60) await slow.post(`repos/${repo}/actions/runs/2/cancel`); };
  assert.deepEqual(await restore({ ...slow, shas, pause: slowPause }), { restarted: 1 }, 'fem minutter om at blive afbrudt');
  const shaky = github({ runs: { [A]: cancelled, [B]: ok, [C]: red } });
  let lookups = 0;
  const flaky = async (p) => { if (p.includes('/runs?') && ++lookups <= 3) throw new Error('502'); return shaky.gh(p); };
  assert.deepEqual(await restore({ ...shaky, gh: flaky, shas, pause: async () => {} }), { restarted: 1 }, 'fejlede opslag proeves igen');
  const quiet = github({ mode: 'shadow', runs: { [A]: cancelled, [B]: cancelled, [C]: ok } });
  assert.deepEqual(await restore({ ...quiet, shas }), { restarted: 0 });
  assert.deepEqual(quiet.calls, []);
});

test('skygge: ny afgoerelse for alle togforloeb, uden et eneste skrivende kald', async () => {
  const cases = [
    ['groent tog', { [A]: ok, [B]: ok, [C]: ok }, 'groen', {}, { verdict: 'groen', agree: true, savedMinutes: 100 }],
    ['skyldig foerst', { [A]: red, [B]: red, [C]: red }, 'roed', {}, { verdict: 'roed', agree: true }],
    ['skyldig midt', { [A]: ok, [B]: red, [C]: red }, 'roed', {}, { verdict: 'roed', agree: true }],
    ['skyldig sidst', { [A]: ok, [B]: ok, [C]: red }, 'roed', {}, { verdict: 'roed', agree: true }],
    ['roed midt, rettet sidst', { [A]: ok, [B]: red, [C]: ok }, 'roed', {}, { verdict: 'roed', agree: true }],
    ['afbrudt koersel', { [A]: ok, [B]: ok, [C]: cancelled }, 'ukendt', {}, { verdict: 'ukendt', agree: null }],
    ['manglende koersel', { [A]: ok, [B]: ok }, 'ukendt', {}, { verdict: 'ukendt', agree: null }],
    ['intet bevis', { [A]: ok, [B]: ok, [C]: ok }, 'groen', { proof: null }, { verdict: 'ukendt', agree: null }],
    ['marketing ikke maalt', { [A]: ok, [B]: ok, [C]: ok }, 'groen', { proof: `mode=shadow base=${BASE} marketing=true ts=ok` }, { verdict: 'ukendt', agree: null }],
    ['marketing maalt', { [A]: ok, [B]: ok, [C]: ok }, 'groen', { proof: `mode=shadow base=${BASE} marketing=true ts=ok`, marketingBuilt: true }, { verdict: 'groen', agree: true }],
    ['ny JS-fil i toget, kun set samlet', { [A]: ok, [B]: ok, [C]: ok }, 'groen', { proof: `mode=shadow base=${BASE} marketing=false ts=red` }, { verdict: 'roed', agree: false }],
  ];
  for (const [name, runs, current, opts, expected] of cases) {
    const hub = github({ mode: 'shadow', runs, ...opts });
    const result = await shadow({ ...hub, shas, current });
    for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value, `${name}: ${key}`);
    assert.deepEqual(hub.calls, [], name);
    assert.match(shadowLine(result, current, 3), /^\[skygge #8505\] tog paa 3: .* Bestemmer intet\.$/);
  }
  const solo = await shadow({ ...github({ runs: {} }), shas, current: 'groen', solo: true });
  assert.equal(solo.verdict, 'uaendret');
  assert.match(solo.reason, /migration/);
});

test('ci.yml: skyggetrinnet kan ikke afgoere noget, foer kontakten er taendt', () => {
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const job = ci.slice(ci.indexOf('\n  marketing-changes:\n'), ci.indexOf('\n  marketing-lint-build:\n'));
  assert.ok(job.includes("marketing: ${{ steps.train.outputs.mode == 'on' && steps.train.outputs.marketing || steps.filter.outputs.marketing }}"));
  const step = job.slice(job.indexOf('id: train\n'));
  assert.match(step, /continue-on-error: true\n\s+timeout-minutes: 2\n/);
  assert.match(step, /if: \$\{\{ steps\.train\.outputs\.mode == 'on' && steps\.train\.outputs\.ts == 'red' \}\}/);
  assert.equal(ci.match(/steps\.train\.outputs/g).length, 4, 'ingen andre laeser skyggens svar');
});
