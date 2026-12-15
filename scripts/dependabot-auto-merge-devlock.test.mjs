// Dev-lockfil-klassifikationen for Dependabot (#9188, fail-closed), flyttet med #9373.
//
// Ventejobbet dependabot-auto-merge.yml er fjernet; merge-toget afgoer nu selv om en
// Dependabot-PR maa merges uden et menneske (dependabotClassification i
// scripts/merge-autotrain.mjs). Filnavnet er bevaret, fordi CI-trinnet "Test Dependabot
// dev-lockfil-klassifikation (#9188)" i ci.yml koerer netop denne fil.
//
// Testen daekker den sti #9188 aabnede: en lockfil-only patch-opdatering af en
// development-afhaengighed maa gaa igennem (kategori c), og ENHVER tvivl giver ejer-go:
// fremmede eller nye filer, manglende diff, manglende eller fremmed metadata, major,
// klassifikatorens roede linjer og misdannet input. Ren Node, intet netvaerk og ingen gh.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dependabotClassification } from './merge-autotrain.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OLD_WORKFLOW = path.join(here, '..', '.github', 'workflows', 'dependabot-auto-merge.yml');

const DEPENDABOT = { login: 'app/dependabot', is_bot: true };
const SAFE = 'c';
const OWNER = 'ejer-go';

/** Dependabots commit-besked med `updated-dependencies:`-blokken (samme kilde som fetch-metadata). */
function message({ name = 'cross-spawn', from = '7.0.5', to = '7.0.6', type = 'patch', depType = 'direct:development', dir = '/marketing' } = {}) {
  return [
    `chore(deps-dev): bump ${name} from ${from} to ${to} in ${dir}`,
    '',
    `Bumps [${name}](https://github.com/example/${name}) from ${from} to ${to}.`,
    '',
    '---',
    'updated-dependencies:',
    `- dependency-name: ${name}`,
    `  dependency-version: ${to}`,
    `  dependency-type: ${depType}`,
    ...(type ? [`  update-type: version-update:semver-${type}`] : []),
    '...',
    '',
    'Signed-off-by: dependabot[bot] <support@github.com>',
  ].join('\n');
}

const commit = (msg = message(), { login = 'dependabot[bot]', parents = 1, sha = 'c'.repeat(40) } = {}) => ({
  sha, parents: Array.from({ length: parents }, () => ({ sha: 'd'.repeat(40) })), author: login ? { login } : null, commit: { message: msg },
});
const lockfile = (dir = 'marketing', extra = {}) => ({ filename: `${dir ? `${dir}/` : ''}package-lock.json`, status: 'modified', ...extra });
const depPr = (overrides = {}) => ({
  number: 42,
  title: 'chore(deps-dev): bump cross-spawn from 7.0.5 to 7.0.6 in /marketing',
  body: 'Bumps [cross-spawn](https://github.com/example/cross-spawn) from 7.0.5 to 7.0.6.',
  author: DEPENDABOT,
  labels: [{ name: 'dependencies' }],
  comments: [],
  ...overrides,
});

/** restFiles og commits sendes som sider (gh api --paginate --slurp), ligesom i toget. */
function classify({ pr = {}, files = [lockfile()], commits = [commit()], shared = null } = {}) {
  return dependabotClassification(depPr(pr), { restFiles: [files], commits: [commits], shared });
}
const category = (opts) => classify(opts).category;

// ── Flytningen ─────────────────────────────────────────────────────────────

test('klassifikationen bor i merge-toget; det gamle ventejob findes ikke laengere', () => {
  assert.equal(fs.existsSync(OLD_WORKFLOW), false, 'dependabot-auto-merge.yml maa ikke komme tilbage ved siden af toget');
  assert.equal(typeof dependabotClassification, 'function');
});

// ── Tilladt: lockfil-only dev patch ───────────────────────────────────────

test('lockfil-only dev patch: kategori (c), ingen ejer-go, aarsagen naevner patch og diff-tjek', () => {
  const c = classify();
  assert.equal(c.category, SAFE);
  assert.equal(c.ownerGo, false);
  assert.match(c.reason, /^Dependabot patch: /);
  assert.match(c.reason, /diff-tjek ok \(1 filer\)/);
});

test('flere lockfiler (rod + undermapper), alle dev patch: kategori (c)', () => {
  const files = [lockfile(''), lockfile('frontend'), lockfile('backend')];
  assert.equal(category({ files }), SAFE);
});

test('indirekte dev-sikkerhedsopdatering uden update-type udledes af beskedens from/to', () => {
  const msg = message({ name: 'minimatch', from: '9.0.5', to: '9.0.6', type: null, depType: 'indirect' });
  assert.equal(category({ commits: [commit(msg)] }), SAFE);
});

test('merge-commit fra main (update-branch) springes over', () => {
  assert.equal(category({ commits: [commit(), commit("Merge branch 'main'", { login: 'someone', parents: 2, sha: 'e'.repeat(40) })] }), SAFE);
});

// ── Fail-closed: alt andet kraever ejer-go ─────────────────────────────────

test('package.json roert uden diff (for stor) eller med andet end en versionslinje: ejer-go', () => {
  const noPatch = classify({ files: [lockfile(), { filename: 'marketing/package.json', status: 'modified' }] });
  assert.equal(noPatch.category, OWNER);
  assert.match(noPatch.reason, /diff mangler/);
  const script = { filename: 'marketing/package.json', status: 'modified', patch: '@@ -5 +5 @@\n-    "postinstall": "true"\n+    "postinstall": "node x.js"' };
  assert.equal(category({ files: [lockfile(), script] }), OWNER);
});

test('fremmed fil ved siden af lockfilen: ejer-go', () => {
  const r = classify({ files: [lockfile(), { filename: 'marketing/vite.config.js', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' }] });
  assert.equal(r.category, OWNER);
  assert.match(r.reason, /fremmed fil: marketing\/vite\.config\.js/);
});

test('lockfil tilfoejet, slettet eller omdoebt: ejer-go', () => {
  for (const status of ['added', 'removed', 'renamed']) {
    assert.equal(category({ files: [lockfile('marketing', { status })] }), OWNER, status);
  }
  assert.equal(category({ files: [lockfile('marketing', { previous_filename: 'web/package-lock.json' })] }), OWNER, 'previous_filename');
});

test('ingen filer eller misdannet filliste: ejer-go', () => {
  assert.equal(category({ files: [] }), OWNER);
  assert.equal(dependabotClassification(depPr(), { restFiles: null, commits: [[commit()]] }).category, OWNER);
  assert.equal(category({ files: [{ status: 'modified' }] }), OWNER, 'manglende filename');
});

test('metadata: ingen commits, fremmed forfatter eller manglende blok giver ejer-go', () => {
  assert.match(classify({ commits: [] }).reason, /ingen commits/);
  assert.equal(dependabotClassification(depPr(), { restFiles: [[lockfile()]], commits: null }).category, OWNER);
  const foreign = classify({ commits: [commit(), commit('fix: lockfile', { login: 'someone', sha: 'e'.repeat(40) })] });
  assert.equal(foreign.category, OWNER);
  assert.match(foreign.reason, /ikke fra Dependabot/);
  assert.equal(category({ commits: [commit(message(), { login: null })] }), OWNER, 'ukendt forfatter');
  assert.match(classify({ commits: [commit('chore(deps-dev): bump cross-spawn')] }).reason, /mangler Dependabot-metadata/);
  const noName = 'chore(deps-dev): bump\n\n---\nupdated-dependencies:\n  dependency-type: direct:development\n...\n';
  assert.match(classify({ commits: [commit(noName)] }).reason, /mangler dependency-name/);
});

test('update-type ukendt eller ikke minor/patch: ejer-go', () => {
  const unknown = message({ type: null });
  // Uden update-type og uden en "[navn](...) from A to B"-linje kan typen ikke udledes.
  const stripped = unknown.replace(/^Bumps .*$/m, '');
  assert.match(classify({ commits: [commit(stripped)] }).reason, /update-type ukendt/);
  const major = classify({ commits: [commit(message({ type: 'major' }))] });
  assert.equal(major.category, OWNER);
  assert.match(major.reason, /semver-major/);
  assert.equal(category({ commits: [commit(message().replace('semver-patch', 'semver-prerelease'))] }), OWNER);
});

test('major i titel/body eller udledt major (ogsaa 0.x-minor): ejer-go', () => {
  assert.equal(classify({ pr: { title: 'chore(deps-dev): bump cross-spawn from 6.0.5 to 7.0.0 in /marketing' } }).reason, 'Dependabot major (titel/body)');
  assert.equal(category({ pr: { body: 'Labels: semver-major' } }), OWNER);
  const derived = message({ from: '7.0.5', to: '8.0.0', type: null });
  assert.equal(category({ commits: [commit(derived)] }), OWNER);
  const zeroMinor = message({ name: 'tiny', from: '0.3.1', to: '0.4.0', type: null });
  assert.equal(category({ commits: [commit(zeroMinor)] }), OWNER);
});

test('klassifikatorens roede linjer (fx risk:high, klaebende ejer-go) staar uaendret', () => {
  const shared = { category: OWNER, label: 'kraever ejer-go', reason: 'risk:high-label', ownerGo: true };
  assert.equal(classify({ shared }), shared);
  const blindSpot = { category: OWNER, label: 'kraever ejer-go', reason: 'Dependabot: ukendt bump eller filer ud over package*.json', ownerGo: true };
  assert.equal(category({ shared: blindSpot }), SAFE, 'kun den blinde vinkel erstattes af togets dom');
});

test('ikke-Dependabot-forfatter: ingen undtagelse (null = klassifikatoren bestemmer)', () => {
  assert.equal(classify({ pr: { author: { login: 'someone' } } }), null);
  assert.equal(classify({ pr: { author: null } }), null);
  assert.equal(classify({ pr: { author: 'dependabot[bot]' } }).category, SAFE, 'login som streng');
});
