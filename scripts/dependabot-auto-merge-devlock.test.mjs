// Test af dependabot-auto-merge.yml's plan B (ejer 5/12, #9188).
//
// Codex reviewer ikke en PR som Dependabot har aabnet, og svarer heller ikke paa en
// `@codex review` fra github-actions[bot] (probe PR #9186). Derfor springer
// lockfil-only patch-bumps af EKSISTERENDE development-afhaengigheder AI-review-trinnet
// over og merges uden et menneske. Dev er ikke harmloest (vite og plugins former
// bundlen), saa filteret er smalt og fail-closed; se kommentaren i workflowet.
//
// Testen koerer klassifikationstrinnets EGEN bash (trukket ud af YAML'en, ikke en
// kopi) med en falsk `gh` paa PATH og lockfil-fixtures, og tjekker strukturen:
// AI-review springes kun over paa skip=true, og merge laases til det klassificerede HEAD.
//
// Kraever bash og jq (findes paa ubuntu-runneren). Mangler de lokalt, springes over.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = path.join(here, '..', '.github', 'workflows', 'dependabot-auto-merge.yml');
const CLASSIFY = 'Classify lockfile-only dev patch (patch only)';
const AI_REVIEW = 'Wait for advisory AI review if present (patch/minor)';
const MERGE = 'Squash-merge PR (patch/minor, admin-bypass af code-owner-review via PAT)';
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);

const hasTool = (cmd) => spawnSync('bash', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).status === 0;
const SKIP = !(hasTool('bash') && hasTool('jq')) && 'bash eller jq mangler';

const steps = () => YAML.parse(fs.readFileSync(WORKFLOW, 'utf8')).jobs['dependabot-auto-merge'].steps;
const step = (name) => {
  const s = steps().find((x) => x.name === name);
  assert.ok(s, `trinnet "${name}" findes`);
  return s;
};

const REG = 'https://registry.npmjs.org';
const tarball = (name, version) => `${REG}/${name}/-/${name.split('/').pop()}-${version}.tgz`;
const pkg = (name, version, extra = {}) => ({
  version,
  resolved: tarball(name, version),
  integrity: `sha512-${name}-${version}`,
  dev: true,
  ...extra,
});
const lock = (packages) => JSON.stringify({ name: 'x', lockfileVersion: 3, packages: { '': { name: 'x' }, ...packages } });
const REACT = { 'node_modules/react': { version: '19.0.0', resolved: `${REG}/react/-/react-19.0.0.tgz` } };
const withCs = (cs, extra = {}) => lock({ 'node_modules/cross-spawn': cs, ...REACT, ...extra });
const DEV_OLD = withCs(pkg('cross-spawn', '7.1.0'));
const DEV_NEW = withCs(pkg('cross-spawn', '7.1.2'));

// Falsk gh: kun de kald trinnet laver. fail-<navn>-filer simulerer API-fejl.
// Ukendte kald fejler hoejt (exit 9).
const GH_STUB = `#!/usr/bin/env bash
set -uo pipefail
echo "$*" >> "$FAKE_DIR/gh.log"
if [ "$1 $2" = "pr view" ]; then [ -f "$FAKE_DIR/fail-pr-view" ] && exit 1; echo "$FAKE_HEAD"; exit 0; fi
if [ "$1 $2" = "pr comment" ]; then printf '%s\\n---\\n' "\${@: -1}" >> "$FAKE_DIR/posted.log"; exit 0; fi
if [ "$1" = "api" ]; then
  for a in "$@"; do
    case "$a" in
      */compare/*) [ -f "$FAKE_DIR/fail-api-compare" ] && exit 1; echo "$FAKE_BASE"; exit 0 ;;
      */pulls/*/files) [ -f "$FAKE_DIR/fail-api-files" ] && exit 1; cat "$FAKE_DIR/files"; exit 0 ;;
      */contents/*)
        [ -f "$FAKE_DIR/fail-api-contents" ] && exit 1
        p="\${a#*contents/}"; f="\${p%%\\?ref=*}"; ref="\${p##*ref=}"
        key=$(echo "$f" | tr '/' '_')
        src="$FAKE_DIR/$ref-$key"
        [ -f "$src" ] || { echo "404 $f@$ref" >&2; exit 1; }
        cat "$src"; exit 0 ;;
    esac
  done
fi
echo "ukendt gh-kald: $*" >&2
exit 9
`;

/** files: {path: [baseContent|null, headContent|null]}; fail: navn paa et kald der fejler. */
function classify({ files, fail, fakeBase = BASE, eventHead = HEAD } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dabot-devlock-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), GH_STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'files'), Object.keys(files).join('\n') + '\n');
  for (const [p, [b, h]] of Object.entries(files)) {
    const key = p.replaceAll('/', '_');
    if (b != null) fs.writeFileSync(path.join(dir, `${BASE}-${key}`), b);
    if (h != null) fs.writeFileSync(path.join(dir, `${HEAD}-${key}`), h);
  }
  if (fail) fs.writeFileSync(path.join(dir, `fail-${fail}`), '');
  const script = step(CLASSIFY).run.replaceAll('${{ github.repository }}', 'o/r');
  assert.doesNotMatch(script, /\$\{\{/, 'ingen andre ${{ }}-udtryk direkte i run-skriptet');
  fs.writeFileSync(path.join(dir, 'script.sh'), script);
  fs.writeFileSync(path.join(dir, 'out'), '');
  // Git Bash paa Windows: "C:/x" ville splitte PATH ved kolonet, saa brug "/c/x".
  const toBash = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):\//, (_, d) => `/${d.toLowerCase()}/`);
  const res = spawnSync('bash', ['-c', `export PATH="${toBash(bin)}:$PATH"; bash "${toBash(path.join(dir, 'script.sh'))}"`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      FAKE_DIR: toBash(dir), FAKE_HEAD: HEAD, FAKE_BASE: fakeBase, EVENT_HEAD_SHA: eventHead,
      PR_NUMBER: '42', GH_TOKEN: 'x', BASE_REF: 'main', GITHUB_OUTPUT: toBash(path.join(dir, 'out')),
    },
  });
  const out = fs.readFileSync(path.join(dir, 'out'), 'utf8');
  const posted = fs.existsSync(path.join(dir, 'posted.log')) ? fs.readFileSync(path.join(dir, 'posted.log'), 'utf8').split('\n---\n').filter((s) => s.trim()) : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return {
    status: res.status, stdout: res.stdout, stderr: res.stderr, posted,
    skip: (out.match(/^skip=(\w+)$/m) ?? [])[1],
    head: (out.match(/^head=(\w+)$/m) ?? [])[1],
  };
}
const one = (b, h) => classify({ files: { 'package-lock.json': [b, h] } }).skip;

// ── Workflow-struktur ──────────────────────────────────────────────────────

test('klassifikationen koerer kun for semver-patch (minor/major faar aldrig skip)', () => {
  assert.equal(step(CLASSIFY).if.trim(), "steps.metadata.outputs.update-type == 'version-update:semver-patch'");
  assert.equal(step(CLASSIFY).id, 'devlock');
  assert.equal(step(CLASSIFY).env.BASE_REF, '${{ github.event.pull_request.base.ref }}', 'base.ref gaar via env');
  assert.equal(step(CLASSIFY).env.EVENT_HEAD_SHA, '${{ github.event.pull_request.head.sha }}', 'event-HEAD gaar via env');
});

test('AI-review-trinnet springes kun over paa devlock skip=true; ellers uaendret patch/minor-betingelse', () => {
  const cond = step(AI_REVIEW).if;
  assert.match(cond, /version-update:semver-patch/);
  assert.match(cond, /version-update:semver-minor/);
  assert.match(cond, /steps\.devlock\.outputs\.skip != 'true'/);
});

test('merge laases til det klassificerede HEAD (--match-head-commit)', () => {
  const m = step(MERGE);
  assert.match(m.run, /gh pr merge .*--match-head-commit "\$MATCH_SHA"/);
  assert.equal(m.env.MATCH_SHA, '${{ steps.devlock.outputs.head || github.event.pull_request.head.sha }}');
});

test('required checks og frontend-smoke er uberoerte af plan B', () => {
  for (const name of ['Wait for required checks (patch/minor)', 'Wait for frontend-smoke (fuld Playwright-suite, patch/minor)']) {
    assert.doesNotMatch(String(step(name).if), /devlock/, `${name} afhaenger ikke af devlock`);
  }
  const all = steps();
  const idx = (n) => all.findIndex((s) => s.name === n);
  assert.ok(idx(CLASSIFY) < idx(AI_REVIEW), 'klassifikation foer AI-review');
  assert.ok(idx('Wait for frontend-smoke (fuld Playwright-suite, patch/minor)') < idx(AI_REVIEW));
});

// ── Tilladt: eksisterende dev-pakke, aegte patch fra npmjs ────────────────

test('dev patch (cross-spawn 7.1.0 -> 7.1.2): skip=true, head sendes videre, synlig kommentar', { skip: SKIP }, () => {
  const r = classify({ files: { 'marketing/package-lock.json': [DEV_OLD, DEV_NEW] } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.skip, 'true', r.stdout + r.stderr);
  assert.equal(r.head, HEAD);
  assert.equal(r.posted.length, 1);
  assert.match(r.posted[0], /AI-review sprunget over/);
  assert.match(r.posted[0], /uden et menneske/);
});

test('flere lockfiler, alle dev patch: skip=true', { skip: SKIP }, () => {
  const r = classify({ files: { 'frontend/package-lock.json': [DEV_OLD, DEV_NEW], 'package-lock.json': [DEV_OLD, DEV_NEW] } });
  assert.equal(r.skip, 'true', r.stdout + r.stderr);
});

test('fjernet dev-pakke maa passere', { skip: SKIP }, () => {
  const b = withCs(pkg('cross-spawn', '7.1.0'), { 'node_modules/old-dev': pkg('old-dev', '1.0.0') });
  assert.equal(one(b, DEV_NEW), 'true');
});

test('hasInstallScript der allerede var true og forbliver true: tilladt', { skip: SKIP }, () => {
  assert.equal(one(withCs(pkg('cross-spawn', '7.1.0', { hasInstallScript: true })), withCs(pkg('cross-spawn', '7.1.2', { hasInstallScript: true }))), 'true');
});

// ── Afvist: kraev AI-review ───────────────────────────────────────────────

test('ny dev-pakke (fandtes ikke foer): kraev AI-review', { skip: SKIP }, () => {
  assert.equal(one(DEV_OLD, withCs(pkg('cross-spawn', '7.1.2'), { 'node_modules/x': pkg('x', '1.0.0') })), 'false');
});

test('ny prod-pakke: kraev AI-review', { skip: SKIP }, () => {
  const { dev, ...prod } = pkg('x', '1.0.0');
  assert.equal(one(DEV_OLD, withCs(pkg('cross-spawn', '7.1.2'), { 'node_modules/x': prod })), 'false');
});

test('fjernet prod-pakke: kraev AI-review', { skip: SKIP }, () => {
  const { dev, ...prod } = pkg('old', '1.0.0');
  assert.equal(one(withCs(pkg('cross-spawn', '7.1.0'), { 'node_modules/old': prod }), DEV_NEW), 'false');
});

test('production-afhaengighed (ingen dev: true): kraev AI-review og ingen kommentar', { skip: SKIP }, () => {
  const { dev: _a, ...b } = pkg('minimatch', '9.0.5');
  const { dev: _b, ...h } = pkg('minimatch', '9.0.6');
  const r = classify({ files: { 'backend/package-lock.json': [lock({ 'node_modules/minimatch': b }), lock({ 'node_modules/minimatch': h })] } });
  assert.equal(r.status, 0);
  assert.equal(r.skip, 'false');
  assert.equal(r.head, undefined, 'intet head-output uden skip');
  assert.equal(r.posted.length, 0);
});

test('devOptional (ikke dev: true): kraev AI-review', { skip: SKIP }, () => {
  const opt = (v) => { const { dev, ...p } = pkg('fsevents', v); return { ...p, devOptional: true }; };
  assert.equal(one(lock({ 'node_modules/fsevents': opt('2.3.2') }), lock({ 'node_modules/fsevents': opt('2.3.3') })), 'false');
});

test('blandet: en dev og en prod-pakke aendret: kraev AI-review', { skip: SKIP }, () => {
  const { dev: _a, ...pb } = pkg('b', '2.0.0');
  const { dev: _b, ...ph } = pkg('b', '2.0.1');
  assert.equal(one(lock({ 'node_modules/a': pkg('a', '1.0.0'), 'node_modules/b': pb }), lock({ 'node_modules/a': pkg('a', '1.0.1'), 'node_modules/b': ph })), 'false');
});

test('pakke skifter fra prod til dev: kraev AI-review', { skip: SKIP }, () => {
  const { dev, ...b } = pkg('a', '1.0.0');
  assert.equal(one(lock({ 'node_modules/a': b }), lock({ 'node_modules/a': pkg('a', '1.0.1') })), 'false');
});

test('resolved-swap med samme version (ny tarball/integrity): kraev AI-review', { skip: SKIP }, () => {
  const evil = { ...pkg('cross-spawn', '7.1.0'), resolved: `${REG}/cross-spawn/-/cross-spawn-7.1.0-evil.tgz`, integrity: 'sha512-evil' };
  assert.equal(one(DEV_OLD, withCs(evil)), 'false');
  assert.equal(one(DEV_OLD, withCs({ ...pkg('cross-spawn', '7.1.0'), integrity: 'sha512-other' })), 'false', 'kun integrity aendret');
});

test('resolved uden for registry.npmjs.org (foer eller efter): kraev AI-review', { skip: SKIP }, () => {
  assert.equal(one(DEV_OLD, withCs({ ...pkg('cross-spawn', '7.1.2'), resolved: 'https://evil.example/cross-spawn-7.1.2.tgz' })), 'false');
  assert.equal(one(DEV_OLD, withCs({ ...pkg('cross-spawn', '7.1.2'), resolved: 'git+ssh://git@github.com/x/cross-spawn.git#abc' })), 'false');
  assert.equal(one(withCs({ ...pkg('cross-spawn', '7.1.0'), resolved: 'https://registry.npmjs.org.evil.example/x.tgz' }), DEV_NEW), 'false');
  const { resolved, ...noResolved } = pkg('cross-spawn', '7.1.2');
  assert.equal(one(DEV_OLD, withCs(noResolved)), 'false', 'manglende resolved');
});

test('nedgradering (7.1.2 -> 7.1.0): kraev AI-review', { skip: SKIP }, () => {
  assert.equal(one(DEV_NEW, DEV_OLD), 'false');
});

test('minor-spring (7.1 -> 7.2) selvom metadata siger patch: kraev AI-review', { skip: SKIP }, () => {
  assert.equal(one(DEV_OLD, withCs(pkg('cross-spawn', '7.2.0'))), 'false');
});

test('prerelease eller build-metadata: kraev AI-review', { skip: SKIP }, () => {
  assert.equal(one(DEV_OLD, withCs(pkg('cross-spawn', '7.1.2-beta.1'))), 'false');
  assert.equal(one(withCs(pkg('cross-spawn', '7.1.0-rc.1')), DEV_NEW), 'false');
  assert.equal(one(DEV_OLD, withCs(pkg('cross-spawn', '7.1.2+build.5'))), 'false');
});

test('hasInstallScript nyt (mangler/false -> true): kraev AI-review', { skip: SKIP }, () => {
  assert.equal(one(DEV_OLD, withCs(pkg('cross-spawn', '7.1.2', { hasInstallScript: true }))), 'false');
  assert.equal(one(withCs(pkg('cross-spawn', '7.1.0', { hasInstallScript: false })), withCs(pkg('cross-spawn', '7.1.2', { hasInstallScript: true }))), 'false');
});

test('manglende eller ikke-streng version: kraev AI-review', { skip: SKIP }, () => {
  const { version, ...noVersion } = pkg('cross-spawn', '7.1.2');
  assert.equal(one(DEV_OLD, withCs(noVersion)), 'false');
  assert.equal(one(DEV_OLD, withCs({ ...pkg('cross-spawn', '7.1.2'), version: 7.12 })), 'false');
  assert.equal(one(DEV_OLD, withCs({ ...pkg('cross-spawn', '7.1.2'), version: '7.1' })), 'false');
  assert.equal(one(DEV_OLD, withCs({ ...pkg('cross-spawn', '7.1.2'), version: 'v7.1.2' })), 'false');
});

test('god lockfil efterfulgt af en daarlig: kraev AI-review', { skip: SKIP }, () => {
  const r = classify({ files: { 'frontend/package-lock.json': [DEV_OLD, DEV_NEW], 'backend/package-lock.json': [DEV_OLD, withCs(pkg('cross-spawn', '7.2.0'))] } });
  assert.equal(r.skip, 'false');
  assert.equal(r.posted.length, 0);
});

test('package.json eller anden fil roert: kraev AI-review', { skip: SKIP }, () => {
  const r = classify({ files: { 'frontend/package.json': ['{}', '{}'], 'frontend/package-lock.json': [DEV_OLD, DEV_NEW] } });
  assert.equal(r.skip, 'false');
  assert.match(r.stdout, /Not lockfile-only/);
});

test('rodposten aendret (package.json-deps flyttet i lockfilen): kraev AI-review', { skip: SKIP }, () => {
  const h = JSON.parse(DEV_NEW);
  h.packages[''].devDependencies = { 'cross-spawn': '^7.1.2' };
  assert.equal(one(DEV_OLD, JSON.stringify(h)), 'false');
});

test('fail-closed: fejl i hvert API-kald giver skip=false', { skip: SKIP }, () => {
  for (const fail of ['pr-view', 'api-compare', 'api-files', 'api-contents']) {
    const r = classify({ files: { 'package-lock.json': [DEV_OLD, DEV_NEW] }, fail });
    assert.equal(r.status, 0, `${fail}: ${r.stderr}`);
    assert.equal(r.skip, 'false', fail);
    assert.equal(r.posted.length, 0, fail);
  }
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, DEV_NEW] }, fakeBase: 'not-a-sha' }).skip, 'false', 'ugyldig merge-base');
});

test('fail-closed: manglende fil, ugyldig JSON, ingen packages eller ingen aendring giver skip=false', { skip: SKIP }, () => {
  assert.equal(classify({ files: { 'package-lock.json': [null, DEV_NEW] } }).skip, 'false');
  assert.equal(one(DEV_OLD, '{not json'), 'false');
  assert.equal(one('{"lockfileVersion":1}', '{"lockfileVersion":1}'), 'false');
  assert.equal(one(DEV_OLD, DEV_OLD), 'false', 'ingen aendring = ingen undtagelse');
});

// ── Haerdning efter gen-review (#9188) ────────────────────────────────────

test('resolved bindes til pakkenavnet: scoped og indlejret pakke passerer', { skip: SKIP }, () => {
  const k = 'node_modules/@vitejs/plugin-react';
  assert.equal(tarball('@vitejs/plugin-react', '4.3.2'), `${REG}/@vitejs/plugin-react/-/plugin-react-4.3.2.tgz`);
  assert.equal(one(lock({ [k]: pkg('@vitejs/plugin-react', '4.3.1') }), lock({ [k]: pkg('@vitejs/plugin-react', '4.3.2') })), 'true');
  const n = 'node_modules/foo/node_modules/cross-spawn';
  assert.equal(one(lock({ [n]: pkg('cross-spawn', '7.1.0') }), lock({ [n]: pkg('cross-spawn', '7.1.2') })), 'true');
});

test('resolved peger paa en anden pakke eller version end noeglen: kraev AI-review', { skip: SKIP }, () => {
  const at = (resolved) => withCs({ ...pkg('cross-spawn', '7.1.2'), resolved });
  assert.equal(one(DEV_OLD, at(`${REG}/evil-pkg/-/evil-pkg-7.1.2.tgz`)), 'false', 'anden pakke paa npmjs');
  assert.equal(one(DEV_OLD, at(`${REG}/cross-spawn/-/cross-spawn-7.1.3.tgz`)), 'false', 'anden version end version-feltet');
  assert.equal(one(DEV_OLD, at(`${REG}/cross-spawn/-/cross-spawn-7.1.2.tgz?x=1`)), 'false', 'ekstra query');
  assert.equal(one(DEV_OLD, at(`${REG}/cross-spawn/-/../../evil/-/evil-7.1.2.tgz`)), 'false', 'sti-tricks');
  const k = 'node_modules/@vitejs/plugin-react';
  const wrongBase = { ...pkg('@vitejs/plugin-react', '4.3.2'), resolved: `${REG}/@vitejs/plugin-react/-/@vitejs/plugin-react-4.3.2.tgz` };
  assert.equal(one(lock({ [k]: pkg('@vitejs/plugin-react', '4.3.1') }), lock({ [k]: wrongBase })), 'false', 'scoped med forkert basename');
  const badBase = withCs({ ...pkg('cross-spawn', '7.1.0'), resolved: `${REG}/other/-/other-7.1.0.tgz` });
  assert.equal(one(badBase, DEV_NEW), 'false', 'base-posten skal ogsaa vaere bundet');
  assert.equal(one(lock({ 'packages/ws': pkg('ws', '1.0.0') }), lock({ 'packages/ws': pkg('ws', '1.0.1') })), 'false', 'noegle uden for node_modules');
  assert.equal(one(lock({ 'node_modules/Bad Name': pkg('Bad Name', '1.0.0') }), lock({ 'node_modules/Bad Name': pkg('Bad Name', '1.0.1') })), 'false', 'ugyldigt pakkenavn');
});

test('aendring uden for "packages" (lockfileVersion, name, requires): kraev AI-review', { skip: SKIP }, () => {
  for (const mut of [(h) => { h.lockfileVersion = 2; }, (h) => { h.name = 'y'; }, (h) => { h.requires = false; }, (h) => { h.dependencies = {}; }]) {
    const h = JSON.parse(DEV_NEW);
    mut(h);
    assert.equal(one(DEV_OLD, JSON.stringify(h)), 'false', JSON.stringify(h).slice(0, 60));
  }
});

test('kun version/resolved/integrity maa aendre sig: dependencies, bin, link, engines, hasInstallScript afvises', { skip: SKIP }, () => {
  const extras = [
    [{}, { dependencies: { 'which': '^2.0.1' } }],
    [{ dependencies: { 'which': '^2.0.1' } }, { dependencies: { 'which': '^2.0.2' } }],
    [{}, { bin: { 'cross-spawn': 'bin/x.js' } }],
    [{}, { link: true }],
    [{}, { engines: { node: '>=8' } }],
    [{ hasInstallScript: true }, {}],
    [{}, { optionalDependencies: { x: '1' } }],
  ];
  for (const [b, h] of extras) {
    assert.equal(one(withCs(pkg('cross-spawn', '7.1.0', b)), withCs(pkg('cross-spawn', '7.1.2', h))), 'false', JSON.stringify([b, h]));
  }
  const same = { dependencies: { which: '^2.0.1' }, bin: { 'cross-spawn': 'bin/x.js' } };
  assert.equal(one(withCs(pkg('cross-spawn', '7.1.0', same)), withCs(pkg('cross-spawn', '7.1.2', same))), 'true', 'uaendrede noegler maa staa');
});

test('integrity skal findes foer og efter: kraev AI-review hvis den mangler', { skip: SKIP }, () => {
  const { integrity: _a, ...noIntB } = pkg('cross-spawn', '7.1.0');
  const { integrity: _b, ...noIntH } = pkg('cross-spawn', '7.1.2');
  assert.equal(one(withCs(noIntB), DEV_NEW), 'false', 'mangler foer');
  assert.equal(one(DEV_OLD, withCs(noIntH)), 'false', 'mangler efter');
  assert.equal(one(DEV_OLD, withCs({ ...pkg('cross-spawn', '7.1.2'), integrity: '' })), 'false', 'tom');
});

test('HEAD flyttet siden koerslen startede: kraev AI-review og ingen kommentar', { skip: SKIP }, () => {
  const r = classify({ files: { 'package-lock.json': [DEV_OLD, DEV_NEW] }, eventHead: 'c'.repeat(40) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.skip, 'false');
  assert.equal(r.head, undefined);
  assert.equal(r.posted.length, 0);
  assert.match(r.stdout, /HEAD moved/);
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, DEV_NEW] }, eventHead: '' }).skip, 'false', 'tom event-SHA');
});
