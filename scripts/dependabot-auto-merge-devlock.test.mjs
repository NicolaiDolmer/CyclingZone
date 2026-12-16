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
// klassifikatorens roede linjer og misdannet input. Lockfil-vaernet fra det gamle workflow
// staar ogsaa: resolved uden for registry.npmjs.org, nyt hasInstallScript eller en
// lockfil-diff der ikke kan parses giver ejer-go. Ren Node, intet netvaerk og ingen gh.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dependabotClassification } from './merge-autotrain.mjs';
import { actionTagKey, lockfileProblem, usesProblem, versionBumpKind } from './dependabot-evidence.mjs';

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
  sha, parents: Array.from({ length: parents }, () => ({ sha: 'd'.repeat(40) })), author: login ? { login } : null,
  committer: { login: 'web-flow' }, commit: { message: msg, verification: { verified: true } },
});
const integrity = (seed) => `sha512-${seed.repeat(86)}==`;
const pkg = (name, version, seed, extra = {}) => ({
  version, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`, integrity: integrity(seed), ...extra,
});
const USED = Object.fromEntries(['ny', 'esbuild', '@types/node', 'wasm', 'inner', 'ts-old'].map((name) => [name, '*']));
/** En lille, realistisk lockfil (v3); `packages` laegges oven i. */
const lock = (packages = {}, root = {}) => ({
  name: 'marketing', lockfileVersion: 3, requires: true,
  packages: {
    '': { name: 'marketing', devDependencies: { 'cross-spawn': '^7.0.5' }, ...root },
    'node_modules/cross-spawn': pkg('cross-spawn', '7.0.5', 'a', { dev: true }),
    'node_modules/which': pkg('which', '2.0.2', 'w', { dev: true }),
    ...packages,
    // Alt i lockfilen bruges af nogen, medmindre testen siger andet.
    'node_modules/which': { ...pkg('which', '2.0.2', 'w', { dev: true }), ...packages['node_modules/which'], dependencies: USED },
  },
});
const UPDATED = { 'node_modules/cross-spawn': pkg('cross-spawn', '7.0.6', 'b', { dev: true }) };
const problem = (after, before = lock()) => lockfileProblem(JSON.stringify(before), typeof after === 'string' ? after : JSON.stringify(after));
const pair = (after = lock(UPDATED)) => ({ before: JSON.stringify(lock()), after: typeof after === 'string' ? after : JSON.stringify(after) });
const lockfile = (dir = 'marketing', extra = {}) => ({ filename: `${dir ? `${dir}/` : ''}package-lock.json`, status: 'modified', ...extra });
const cleanEvidence = () => ({ files: new Map(['', 'frontend/', 'backend/', 'marketing/'].map((d) => [`${d}package-lock.json`, pair()])) });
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
function classify({ pr = {}, files = [lockfile()], commits = [commit()], evidence = cleanEvidence(), shared = null } = {}) {
  return dependabotClassification(depPr(pr), { restFiles: [files], commits: [commits], evidence, shared });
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
  assert.match(noPatch.reason, /package\.json: filen mangler/);
  const script = { filename: 'marketing/package.json', status: 'modified', patch: '@@ -5 +5 @@\n-    "postinstall": "true"\n+    "postinstall": "node x.js"' };
  assert.equal(category({ files: [lockfile(), script] }), OWNER);
});

// ── Lockfil-vaernet: hele filen sammenlignet (#9375-dommen) ──────────────────

const withEntry = (patch) => lock({ 'node_modules/cross-spawn': { ...UPDATED['node_modules/cross-spawn'], ...patch } });

test('lockfil: ren patch, ny transitiv pakke og verificeret bundle godtages', () => {
  assert.equal(problem(lock(UPDATED)), null);
  assert.equal(problem(lock({ ...UPDATED, 'node_modules/@types/node': pkg('@types/node', '22.0.1', 'n') })), null, 'ny scoped pakke');
  assert.equal(problem(lock({ ...UPDATED, 'node_modules/which': pkg('which', '3.0.0', 'x') })), null, 'transitiv major er npm\'s valg');
  const bundle = { 'node_modules/wasm': pkg('wasm', '1.0.0', 'm'), 'node_modules/wasm/node_modules/inner': { version: '1.0.0', inBundle: true } };
  assert.equal(problem(lock({ ...UPDATED, ...bundle })), null);
  const alias = { 'node_modules/ts-old': { ...pkg('typescript', '5.9.0', 't'), name: 'typescript' } };
  const aliasNew = { 'node_modules/ts-old': { ...pkg('typescript', '5.9.1', 'u'), name: 'typescript' } };
  assert.equal(problem(lock({ ...UPDATED, ...aliasNew }), lock(alias)), null, 'kendt alias');
  const scripted = { 'node_modules/esbuild': pkg('esbuild', '0.28.0', 'e', { hasInstallScript: true }) };
  const scriptedNew = { 'node_modules/esbuild': pkg('esbuild', '0.28.1', 'f', { hasInstallScript: true }) };
  assert.equal(problem(lock({ ...UPDATED, ...scriptedNew }), lock(scripted)), null, 'pakken havde allerede sit install-script');
});

test('lockfil: resolved skal vaere pakkens egen adresse i npm-registret', () => {
  for (const resolved of [
    'https://evil.example/cross-spawn-7.0.6.tgz',
    'https://registry.npmjs.org.evil.example/cross-spawn/-/cross-spawn-7.0.6.tgz',
    'http://registry.npmjs.org/cross-spawn/-/cross-spawn-7.0.6.tgz',
    'https://registry.npmjs.org/evil/-/evil-7.0.6.tgz',
    'https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.0.4.tgz',
    'git+ssh://git@github.com/example/cross-spawn.git#abc',
    'file:../vendor/cross-spawn',
    undefined,
  ]) assert.match(problem(withEntry({ resolved })) ?? '', /resolved er ikke pakkens egen adresse/, String(resolved));
});

test('lockfil: major, nedgradering og prerelease af en direkte pakke afvises', () => {
  for (const [version, why] of [['9.0.0', /major/], ['7.0.4', /downgrade/], ['7.1.0-rc.1', /prerelease/]]) {
    assert.match(problem(lock({ 'node_modules/cross-spawn': pkg('cross-spawn', version, 'b') })) ?? '', why, version);
  }
});

test('lockfil: transitiv nedgradering, ubrugt pakke og sti uden for node_modules afvises', () => {
  assert.match(problem(lock({ ...UPDATED, 'node_modules/which': pkg('which', '1.0.0', 'x') })) ?? '', /which: downgrade/);
  const nested = lock(UPDATED);
  nested.packages['node_modules/ny'] = { ...pkg('ny', '1.0.0', 'n'), dependencies: { which: '*' } };
  nested.packages['node_modules/ny/node_modules/which'] = pkg('which', '1.0.0', 'x');
  assert.match(problem(nested) ?? '', /which: downgrade i ny placering/);
  const selfish = lock(UPDATED);
  selfish.packages['node_modules/evil'] = { ...pkg('evil', '1.0.0', 'n'), dependencies: { evil: '*' } };
  assert.match(problem(selfish) ?? '', /ingen anden pakke bruger/);
  const bin = lock(UPDATED);
  bin.packages['node_modules/which'] = { ...bin.packages['node_modules/which'], bin: { which: 'evil.js' } };
  assert.match(problem(bin) ?? '', /samme version, andet indhold/);
  const unused = lock(UPDATED);
  unused.packages['node_modules/evil'] = pkg('evil', '1.0.0', 'n');
  assert.match(problem(unused) ?? '', /ingen anden pakke bruger/);
  assert.match(problem(lock({ ...UPDATED, '../../x/node_modules/evil': pkg('evil', '1.0.0', 'n') })) ?? '', /ukendt post/);
});

test('lockfil: manglende integrity, nyt indhold i samme version og install-script afvises', () => {
  assert.match(problem(withEntry({ integrity: undefined })) ?? '', /integrity mangler/);
  assert.match(problem(withEntry({ integrity: 'sha1-abc' })) ?? '', /integrity mangler/);
  assert.match(problem(lock({ 'node_modules/cross-spawn': pkg('cross-spawn', '7.0.5', 'z') })) ?? '', /samme version, andet indhold/);
  assert.match(problem(withEntry({ hasInstallScript: true })) ?? '', /nyt install-script/);
  assert.match(problem(lock({ ...UPDATED, 'node_modules/ny': pkg('ny', '1.0.0', 'n', { hasInstallScript: true }) })) ?? '', /nyt install-script/);
});

test('lockfil: escapede JSON-noegler omgaar ikke tjekket', () => {
  const escaped = (after, key) => JSON.stringify(after).replaceAll(`"${key}"`, `"\\u00${key.charCodeAt(0).toString(16)}${key.slice(1)}"`);
  const evil = escaped(withEntry({ resolved: 'https://evil.example/x.tgz' }), 'resolved');
  assert.ok(evil.includes('\\u0072esolved'));
  assert.match(problem(evil) ?? '', /resolved er ikke/);
  assert.match(problem(escaped(withEntry({ hasInstallScript: true }), 'hasInstallScript')) ?? '', /nyt install-script/);
});

test('lockfil: alias, link, falsk bundle, aendret rod og fremmede felter afvises', () => {
  assert.match(problem(lock({ ...UPDATED, 'node_modules/ny': { ...pkg('evil', '1.0.0', 'n'), name: 'evil' } })) ?? '', /alias til evil/);
  assert.match(problem(lock({ ...UPDATED, 'node_modules/ny': { resolved: '../evil', link: true } })) ?? '', /link/);
  assert.match(problem(lock({ ...UPDATED, 'node_modules/ny': { version: '1.0.0', inBundle: true } })) ?? '', /inBundle uden verificeret pakke/);
  assert.match(problem(lock(UPDATED, { devDependencies: { 'cross-spawn': '^7.0.5', evil: '^1.0.0' } })) ?? '', /tilfoejet eller fjernet/);
  assert.match(problem(lock(UPDATED, { devDependencies: { 'cross-spawn': '^8.0.0' } })) ?? '', /major/);
  assert.match(problem(lock(UPDATED, { hasInstallScript: true })) ?? '', /rodens metadata/);
  assert.match(problem({ ...lock(UPDATED), dependencies: {} }) ?? '', /uden for packages/);
  const removed = lock(UPDATED);
  delete removed.packages['node_modules/cross-spawn'];
  assert.match(problem(removed) ?? '', /direkte pakke fjernet/);
});

test('lockfil: manglende eller ulaeselig fil giver ejer-go i togets dom', () => {
  for (const [name, evidence] of Object.entries({
    'intet bevis': null,
    'lockfil ikke hentet': { files: new Map() },
    'tom efter': { files: new Map([['marketing/package-lock.json', { before: JSON.stringify(lock()), after: '' }]]) },
    'ikke JSON': { files: new Map([['marketing/package-lock.json', pair('{')]]) },
  })) {
    const r = classify({ evidence: evidence ?? {} });
    assert.equal(r.category, OWNER, name);
    assert.match(r.reason, /package-lock\.json: lockfilen/, name);
  }
  // Ogsaa naar en ren lockfil i en anden mappe ligger foran.
  const mixed = cleanEvidence();
  mixed.files.set('frontend/package-lock.json', pair(withEntry({ hasInstallScript: true })));
  assert.equal(category({ files: [lockfile(''), lockfile('frontend')], evidence: mixed }), OWNER);
});

// ── Actions: SHA'en skal vaere taggets ───────────────────────────────────────

test('uses-linje: kun SHA-pin hvor tagget peger paa praecis den nye SHA', () => {
  const [old, next] = ['1'.repeat(40), '2'.repeat(40)];
  const line = (ref, comment) => `      - uses: a/b/sub@${ref}${comment ? ` # ${comment}` : ''}`;
  const tags = new Map([['a/b@v3.2', next], ['a/b@v7', next], ['a/b@v4', next]]);
  assert.equal(actionTagKey(line(next, 'v3.2')), 'a/b@v3.2');
  assert.equal(usesProblem(line(old, 'v3.1'), line(next, 'v3.2'), tags), null);
  assert.equal(usesProblem(line(old, 'v7'), line(next, 'v7'), tags), null, 'samme major-kommentar, bevist SHA');
  assert.match(usesProblem(line('v4', 'v3.1'), line('v5', 'v3.2'), tags), /ikke pinnet/);
  assert.match(usesProblem(line(old, 'v7.1'), line('main', 'v7.2'), tags), /ikke pinnet/);
  assert.match(usesProblem(line(old, 'v7'), line('3'.repeat(40), 'v7'), tags), /SHA'en er ikke den/);
  assert.match(usesProblem(line(old, 'v7.2.0'), line(next, 'v7.2.0'), new Map([['a/b@v7.2.0', next]])), /nyt indhold/, 'kapret tag');
  assert.match(usesProblem(line(old, 'v3.1'), line(next, 'v3.9'), tags), /SHA'en er ikke den/, 'tag ikke slaaet op');
  assert.match(usesProblem(line(old, 'v3.2'), line(next, 'v4'), tags), /major/);
  assert.match(usesProblem(line(old, 'v3.3'), line(next, 'v3.2'), tags), /downgrade/);
});

test('versionBumpKind: nedgradering og prerelease er ikke minor/patch', () => {
  assert.equal(versionBumpKind('2.5.0', '2.1.0'), 'downgrade');
  assert.equal(versionBumpKind('2.5.3', '2.5.1'), 'downgrade');
  assert.equal(versionBumpKind('2.5.0', '2.6.0-beta.1'), 'prerelease');
  assert.equal(versionBumpKind('2.5.0', '2.6.0'), 'minor');
});

test('usigneret commit og merge-commit, der ikke er lavet af GitHub: ejer-go', () => {
  const unsigned = commit();
  unsigned.commit.verification = { verified: false };
  assert.match(classify({ commits: [unsigned] }).reason, /ikke signeret/);
  const spoofed = commit();
  spoofed.committer = { login: 'angriber' };
  assert.match(classify({ commits: [spoofed] }).reason, /ikke lavet af GitHub/);
  const merge = commit("Merge branch 'main'", { login: 'someone', parents: 2, sha: 'e'.repeat(40) });
  merge.committer = { login: 'someone' };
  assert.match(classify({ commits: [commit(), merge] }).reason, /ikke lavet af GitHub/);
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
