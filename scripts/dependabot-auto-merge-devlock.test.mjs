// Test af dependabot-auto-merge.yml's plan B (ejer 5/12, #9188).
//
// Codex reviewer ikke en PR som Dependabot har aabnet, og svarer heller ikke paa en
// `@codex review` fra github-actions[bot] (probe PR #9186). Derfor springer
// lockfil-only patch-bumps af development-afhaengigheder AI-review-trinnet over.
// Alt andet er uaendret fail-closed.
//
// Testen koerer klassifikationstrinnets EGEN bash (trukket ud af YAML'en, ikke en
// kopi) med en falsk `gh` paa PATH og rigtige lockfil-fixtures, og tjekker at
// AI-review-trinnet kun springes over naar klassifikationen siger skip=true.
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

const lock = (packages) => JSON.stringify({ name: 'x', lockfileVersion: 3, packages: { '': { name: 'x' }, ...packages } });
const DEV_OLD = lock({ 'node_modules/cross-spawn': { version: '7.1.0', dev: true }, 'node_modules/react': { version: '19.0.0' } });
const DEV_NEW = lock({ 'node_modules/cross-spawn': { version: '7.1.2', dev: true }, 'node_modules/react': { version: '19.0.0' } });

// Falsk gh: kun de kald trinnet laver. Ukendte kald fejler hoejt (exit 9).
const GH_STUB = `#!/usr/bin/env bash
set -uo pipefail
echo "$*" >> "$FAKE_DIR/gh.log"
[ -f "$FAKE_DIR/fail-$1-$2" ] && exit 1
if [ "$1 $2" = "pr view" ]; then echo "$FAKE_HEAD"; exit 0; fi
if [ "$1 $2" = "pr comment" ]; then printf '%s\\n---\\n' "\${@: -1}" >> "$FAKE_DIR/posted.log"; exit 0; fi
if [ "$1" = "api" ]; then
  for a in "$@"; do
    case "$a" in
      */compare/*) echo "$FAKE_BASE"; exit 0 ;;
      */pulls/*/files) cat "$FAKE_DIR/files"; exit 0 ;;
      */contents/*)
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

/** files: {path: [baseContent|null, headContent|null]} */
function classify({ files, failCmd } = {}) {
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
  if (failCmd) fs.writeFileSync(path.join(dir, `fail-${failCmd}`), '');
  const script = step(CLASSIFY).run
    .replaceAll('${{ github.repository }}', 'o/r')
    .replaceAll('${{ github.event.pull_request.base.ref }}', 'main');
  fs.writeFileSync(path.join(dir, 'script.sh'), script);
  fs.writeFileSync(path.join(dir, 'out'), '');
  // Git Bash paa Windows: "C:/x" ville splitte PATH ved kolonet, saa brug "/c/x".
  const toBash = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):\//, (_, d) => `/${d.toLowerCase()}/`);
  const res = spawnSync('bash', ['-c', `export PATH="${toBash(bin)}:$PATH"; bash "${toBash(path.join(dir, 'script.sh'))}"`], {
    encoding: 'utf8',
    env: { ...process.env, FAKE_DIR: toBash(dir), FAKE_HEAD: HEAD, FAKE_BASE: BASE, PR_NUMBER: '42', GH_TOKEN: 'x', GITHUB_OUTPUT: toBash(path.join(dir, 'out')) },
  });
  const out = fs.readFileSync(path.join(dir, 'out'), 'utf8');
  const posted = fs.existsSync(path.join(dir, 'posted.log')) ? fs.readFileSync(path.join(dir, 'posted.log'), 'utf8').split('\n---\n').filter((s) => s.trim()) : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, skip: (out.match(/^skip=(\w+)$/m) ?? [])[1], posted };
}

// ── Workflow-struktur ──────────────────────────────────────────────────────

test('klassifikationen koerer kun for semver-patch (minor/major faar aldrig skip)', () => {
  assert.equal(step(CLASSIFY).if.trim(), "steps.metadata.outputs.update-type == 'version-update:semver-patch'");
  assert.equal(step(CLASSIFY).id, 'devlock');
});

test('AI-review-trinnet springes kun over paa devlock skip=true; ellers uaendret patch/minor-betingelse', () => {
  const cond = step(AI_REVIEW).if;
  assert.match(cond, /version-update:semver-patch/);
  assert.match(cond, /version-update:semver-minor/);
  assert.match(cond, /steps\.devlock\.outputs\.skip != 'true'/);
});

test('required checks, frontend-smoke og merge-trinnet er uberoerte af plan B', () => {
  for (const name of ['Wait for required checks (patch/minor)', 'Wait for frontend-smoke (fuld Playwright-suite, patch/minor)']) {
    assert.doesNotMatch(String(step(name).if), /devlock/, `${name} afhaenger ikke af devlock`);
  }
  const all = steps();
  const idx = (n) => all.findIndex((s) => s.name === n);
  assert.ok(idx(CLASSIFY) < idx(AI_REVIEW), 'klassifikation foer AI-review');
  assert.ok(idx('Wait for frontend-smoke (fuld Playwright-suite, patch/minor)') < idx(AI_REVIEW));
});

// ── Klassifikationens adfaerd (fail-closed) ────────────────────────────────

test('lockfil-only dev patch (cross-spawn 7.1.0 -> 7.1.2): skip=true og en synlig kommentar', { skip: SKIP }, () => {
  const r = classify({ files: { 'marketing/package-lock.json': [DEV_OLD, DEV_NEW] } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.skip, 'true', r.stdout);
  assert.equal(r.posted.length, 1);
  assert.match(r.posted[0], /AI-review sprunget over/);
});

test('flere lockfiler, alle dev patch: skip=true', { skip: SKIP }, () => {
  const r = classify({ files: { 'frontend/package-lock.json': [DEV_OLD, DEV_NEW], 'package-lock.json': [DEV_OLD, DEV_NEW] } });
  assert.equal(r.skip, 'true', r.stdout + r.stderr);
});

test('production-afhaengighed (ingen dev: true): kraev AI-review', { skip: SKIP }, () => {
  const b = lock({ 'node_modules/minimatch': { version: '9.0.5' } });
  const h = lock({ 'node_modules/minimatch': { version: '9.0.6' } });
  const r = classify({ files: { 'backend/package-lock.json': [b, h] } });
  assert.equal(r.status, 0);
  assert.equal(r.skip, 'false');
  assert.equal(r.posted.length, 0);
});

test('blandet: en dev og en prod-pakke aendret: kraev AI-review', { skip: SKIP }, () => {
  const b = lock({ 'node_modules/a': { version: '1.0.0', dev: true }, 'node_modules/b': { version: '2.0.0' } });
  const h = lock({ 'node_modules/a': { version: '1.0.1', dev: true }, 'node_modules/b': { version: '2.0.1' } });
  assert.equal(classify({ files: { 'package-lock.json': [b, h] } }).skip, 'false');
});

test('minor-spring i lockfilen (7.1 -> 7.2) selvom metadata siger patch: kraev AI-review', { skip: SKIP }, () => {
  const h = lock({ 'node_modules/cross-spawn': { version: '7.2.0', dev: true }, 'node_modules/react': { version: '19.0.0' } });
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, h] } }).skip, 'false');
});

test('pakke skifter fra prod til dev: kraev AI-review', { skip: SKIP }, () => {
  const b = lock({ 'node_modules/a': { version: '1.0.0' } });
  const h = lock({ 'node_modules/a': { version: '1.0.1', dev: true } });
  assert.equal(classify({ files: { 'package-lock.json': [b, h] } }).skip, 'false');
});

test('ny transitiv dev-pakke tilfoejet ved patch: skip=true; ny prod-pakke: kraev AI-review', { skip: SKIP }, () => {
  const added = (extra) => lock({ 'node_modules/cross-spawn': { version: '7.1.2', dev: true }, 'node_modules/react': { version: '19.0.0' }, ...extra });
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, added({ 'node_modules/x': { version: '1.0.0', dev: true } })] } }).skip, 'true');
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, added({ 'node_modules/x': { version: '1.0.0' } })] } }).skip, 'false');
});

test('package.json eller anden fil roert: kraev AI-review', { skip: SKIP }, () => {
  const r = classify({ files: { 'frontend/package.json': ['{}', '{}'], 'frontend/package-lock.json': [DEV_OLD, DEV_NEW] } });
  assert.equal(r.skip, 'false');
  assert.match(r.stdout, /Not lockfile-only/);
});

test('rodposten aendret (package.json-deps flyttet i lockfilen): kraev AI-review', { skip: SKIP }, () => {
  const h = JSON.parse(DEV_NEW);
  h.packages[''].devDependencies = { 'cross-spawn': '^7.1.2' };
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, JSON.stringify(h)] } }).skip, 'false');
});

test('fail-closed: API-fejl, manglende fil, ugyldig JSON eller ingen packages giver skip=false', { skip: SKIP }, () => {
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, DEV_NEW] }, failCmd: 'pr-view' }).skip, 'false');
  assert.equal(classify({ files: { 'package-lock.json': [null, DEV_NEW] } }).skip, 'false');
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, '{not json'] } }).skip, 'false');
  assert.equal(classify({ files: { 'package-lock.json': ['{"lockfileVersion":1}', '{"lockfileVersion":1}'] } }).skip, 'false');
  assert.equal(classify({ files: { 'package-lock.json': [DEV_OLD, DEV_OLD] } }).skip, 'false', 'ingen aendring = ingen undtagelse');
});
