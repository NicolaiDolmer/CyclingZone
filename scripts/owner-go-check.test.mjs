import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alreadyWarned, evaluateOwnerGo, hasBeforeAfterEvidence, isCarryable, isPlayerFacing, isUiOnly, ownerMarkers, reviewMarkers, staleCommentBody } from './lib/owner-go-sha.mjs';
import { checkPr, main, makePlayerFacingChanged, parseArgs } from './owner-go-check.mjs';
import { hasOwnerMergeApproval, ownerGoApproved } from './merge-autotrain.mjs';
import { isTestFile } from './merge-queue-classify.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const mk = (sha, extra = '') => `${extra}\n<!-- merge-autotrain: ejer-merge sha=${sha} -->`;
const comment = (body, login = 'NicolaiDolmer', at = '2026-12-08T10:00:00Z') => ({ body, author: { login }, createdAt: at });

test('isPlayerFacing = klassifikatorens UI, spillertekst og spillertal, minus tests', () => {
  for (const p of ['frontend/src/pages/X.tsx', 'frontend/public/locales/da/riders.json', 'frontend/public/locales/en/help.json',
    'frontend/src/pages/PatchNotesPage.jsx', 'frontend/index.html', 'frontend/public/logo.svg', 'backend/lib/economy.js', 'backend/lib/salaryCalc.js']) assert.ok(isPlayerFacing(p), p);
  // FOER: testfiler i frontend/src ugyldiggjorde go'et ved en fejl.
  for (const p of ['backend/routes/x.js', 'scripts/x.mjs', 'docs/help.md', 'frontend/e2e/x.spec.ts',
    'frontend/src/pages/PatchNotesPage.test.js', 'frontend/src/lib/x.test.jsx', 'frontend/src/__tests__/a.test.js']) assert.ok(!isPlayerFacing(p), p);
  // En hel test-mappe under frontend/src er produktionskode (dirigent 9/12).
  assert.ok(isPlayerFacing('frontend/src/__tests__/a.js'));
});

test('isUiOnly: UI uden spillertekst og spillertal', () => {
  for (const p of ['frontend/src/pages/X.tsx', 'frontend/src/index.css', 'frontend/public/logo.svg']) assert.ok(isUiOnly(p), p);
  for (const p of ['frontend/public/locales/en/help.json', 'frontend/src/pages/PatchNotesPage.jsx', 'frontend/src/data/patchNotes.js',
    'frontend/index.html', 'backend/lib/economy.js']) assert.ok(!isUiOnly(p), p);
});

test('ownerMarkers: kun ejerens konto, kronologisk', () => {
  const list = ownerMarkers([
    comment(mk(B), 'NicolaiDolmer', '2026-12-08T12:00:00Z'),
    comment(mk(C), 'mallory'),
    comment(mk(A), 'NicolaiDolmer', '2026-12-08T09:00:00Z'),
  ], 'NicolaiDolmer');
  assert.deepEqual(list.map((m) => m.sha), [A, B]);
});

const never = () => { throw new Error('maa ikke kaldes'); };

test('ingen markoer = ugyldig', () => {
  assert.equal(evaluateOwnerGo({ headSha: A, markers: [], playerFacingChanged: never }).code, 'missing');
});

test('markoer paa HEAD = gyldig (ogsaa kort sha)', () => {
  const v = evaluateOwnerGo({ headSha: A, markers: [{ sha: A.slice(0, 9), body: '' }], playerFacingChanged: never });
  assert.equal(v.valid, true);
  assert.equal(v.code, 'head');
});

test('FOER/EFTER #9305: HEAD flyttet med spillervendt aendring = ugyldig med filerne', () => {
  const v = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: () => ['frontend/src/components/ContributionLeaderboard.tsx'] });
  assert.equal(v.valid, false);
  assert.equal(v.code, 'stale');
  assert.deepEqual(v.files, ['frontend/src/components/ContributionLeaderboard.tsx']);
  assert.match(v.reason, /vis ejeren et nyt foer\/efter-billede/);
});

test('HEAD flyttet uden spillervendt aendring (tests, update-branch) = go baeres med', () => {
  const v = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: () => [] });
  assert.equal(v.valid, true);
  assert.equal(v.code, 'carried');
});

test('ukendte aendringer (force-push, >300 filer) = ugyldig (fail-closed)', () => {
  assert.equal(evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: () => null }).code, 'unknown');
});

test('nyt go efter spillervendt aendring kraever nyt foer/efter eller praecis delta', () => {
  const changed = () => ['frontend/src/x.tsx'];
  const bare = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }, { sha: B, body: mk(B, 'ejer sagde merge') }], playerFacingChanged: changed });
  assert.equal(bare.code, 'no-evidence');
  const link = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }, { sha: B, body: mk(B, 'Nyt før/efter: https://github.com/x/pull/1#issuecomment-2') }], playerFacingChanged: changed });
  assert.equal(link.valid, true);
  const delta = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }, { sha: B, body: mk(B, `efter at have set diffen ${A.slice(0, 8)}..${B.slice(0, 8)}`) }], playerFacingChanged: changed });
  assert.equal(delta.valid, true);
  const wrongDelta = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }, { sha: B, body: mk(B, `diffen ${C.slice(0, 8)}..${B.slice(0, 8)}`) }], playerFacingChanged: changed });
  assert.equal(wrongDelta.code, 'no-evidence');
  const techOnly = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }, { sha: B, body: mk(B) }], playerFacingChanged: () => [] });
  assert.equal(techOnly.valid, true);
});

test('hasBeforeAfterEvidence: foer/efter skal have link eller billede paa linjen', () => {
  assert.equal(hasBeforeAfterEvidence('Nyt foer/efter: se issuet'), false);
  assert.equal(hasBeforeAfterEvidence('Før/efter ![x](https://a/b.png)'), true);
});

test('stale-kommentar: dansk, filer, EN kommentar pr. markoer (ikke pr. push)', () => {
  const verdict = { markerSha: A, files: ['frontend/src/a.tsx'] };
  const body = staleCommentBody({ verdict, headSha: B });
  assert.match(body, /Ejer-go gælder ikke længere/);
  assert.match(body, /`frontend\/src\/a\.tsx`/);
  assert.equal(alreadyWarned([{ body }], A), true);
  assert.equal(alreadyWarned([{ body }], B), false);
});

// Regel 4: review-daekket UI-delta (dirigent-review 8/12, ejerens klage paa #9305).
const review = (sha, extra = '', login = 'NicolaiDolmer') => comment(`<!-- claude-review: clean sha=${sha} -->\n**Claude-review:** ren. ${extra}`, login);

test('FOER/EFTER CSS-rettelse: UI-delta uden tekst + review paa praecis deltaet bevarer go', () => {
  const css = () => ['frontend/src/index.css'];
  const without = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: css });
  assert.equal(without.code, 'stale');
  const reviews = reviewMarkers([review(B, `delta ${A.slice(0, 8)}..${B.slice(0, 8)}`)], 'NicolaiDolmer');
  const kept = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: css, reviews });
  assert.equal(kept.valid, true);
  assert.equal(kept.code, 'carried-reviewed');
});

test('review-undtagelsen: aldrig for spillertekst/tal, forkert delta, forkert sha eller fremmed konto', () => {
  const delta = `delta ${A.slice(0, 8)}..${B.slice(0, 8)}`;
  const ok = reviewMarkers([review(B, delta)], 'NicolaiDolmer');
  for (const f of ['frontend/public/locales/en/help.json', 'frontend/src/data/patchNotes.js', 'frontend/index.html', 'backend/lib/economy.js']) {
    assert.equal(evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: () => ['frontend/src/x.css', f], reviews: ok }).code, 'stale', f);
  }
  const css = () => ['frontend/src/x.css'];
  const wrongRange = reviewMarkers([review(B, `delta ${C.slice(0, 8)}..${B.slice(0, 8)}`)], 'NicolaiDolmer');
  assert.equal(evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: css, reviews: wrongRange }).code, 'stale');
  const wrongSha = reviewMarkers([review(C, delta)], 'NicolaiDolmer');
  assert.equal(evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: css, reviews: wrongSha }).code, 'stale');
  assert.deepEqual(reviewMarkers([review(B, delta, 'mallory')], 'NicolaiDolmer'), []);
  const blocking = reviewMarkers([comment(`<!-- claude-review: blocking sha=${B} --> ${delta}`)], 'NicolaiDolmer');
  assert.deepEqual(blocking, []);
});

test('review-undtagelsen gaelder ogsaa et nyt go efter et review-daekket UI-delta', () => {
  const reviews = reviewMarkers([review(B, `${A.slice(0, 8)}..${B.slice(0, 8)}`)], 'NicolaiDolmer');
  const v = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }, { sha: B, body: mk(B) }], playerFacingChanged: () => ['frontend/src/x.css'], reviews });
  assert.equal(v.valid, true);
});

test('toget og koeen er enige: hasOwnerMergeApproval bruger evaluateOwnerGo', () => {
  const comments = [comment(mk(A)), review(B, `${A.slice(0, 8)}..${B.slice(0, 8)}`)];
  const opts = { headSha: B, ownerLogin: 'NicolaiDolmer' };
  assert.equal(hasOwnerMergeApproval(comments, opts), false, 'uden diff-viden: kun markoer paa HEAD');
  assert.equal(hasOwnerMergeApproval(comments, { ...opts, playerFacingChanged: () => ['frontend/src/x.css'] }), true);
  assert.equal(hasOwnerMergeApproval(comments, { ...opts, playerFacingChanged: () => ['frontend/public/locales/en/x.json'] }), false);
  assert.equal(hasOwnerMergeApproval([comment(mk(A)), comment(mk(B))], { ...opts, playerFacingChanged: () => ['frontend/src/x.tsx'] }), false, 'nyt go uden foer/efter');
  assert.equal(hasOwnerMergeApproval([comment(mk(B))], opts), true);
});

// main --notify-stale: fake gh med pr view, compare og kommentar-POST.
function fakeGh({ comments, diffs, files = [{ path: 'frontend/src/a.tsx' }] }) {
  const posted = [];
  const gh = (args, input) => {
    const a = args.join(' ');
    if (args[0] === 'pr' && args[1] === 'view') {
      return JSON.stringify({ number: 9305, title: 'feat(ui): x', body: '', isCrossRepository: false, headRefOid: B, baseRefName: 'main', isDraft: false,
        labels: [], author: { login: 'NicolaiDolmer' }, files, comments });
    }
    if (/compare\/main\.\.\./.test(a)) return ghDiffs(diffs)(args);
    if (args[0] === 'api' && args.includes('POST')) { posted.push(JSON.parse(input).body); return '{}'; }
    throw new Error(`uventet gh: ${a}`);
  };
  return { gh, posted };
}

test('main --notify-stale: EN kommentar, og ingen ny ved naeste push paa samme markoer', () => {
  const diffs = { [A]: { 'frontend/src/a.tsx': '+1' }, [B]: { 'frontend/src/a.tsx': '+2' } };
  const first = fakeGh({ comments: [comment(mk(A))], diffs });
  assert.equal(main(['--pr', '9305', '--notify-stale'], { gh: first.gh, log: () => {} }), 0);
  assert.equal(first.posted.length, 1);
  assert.match(first.posted[0], /owner-go-stale: marker=a{40} head=b{40}/);
  const again = fakeGh({ comments: [comment(mk(A)), comment(first.posted[0])], diffs });
  main(['--pr', '9305', '--notify-stale'], { gh: again.gh, log: () => {} });
  assert.equal(again.posted.length, 0);
});

test('main --notify-stale: review-daekket CSS-delta skriver ingen kommentar', () => {
  const diffs = { [A]: { 'frontend/src/a.css': '+1' }, [B]: { 'frontend/src/a.css': '+2' } };
  const { gh, posted } = fakeGh({ comments: [comment(mk(A)), review(B, `${A.slice(0, 8)}..${B.slice(0, 8)}`)], diffs, files: [{ path: 'frontend/src/a.css' }] });
  main(['--pr', '9305', '--notify-stale'], { gh, log: () => {} });
  assert.equal(posted.length, 0);
});

// Fake compare: diffs[sha] = PR'ens egen diff mod main ved det hoved ({filename: patch}).
// bases[sha] = merge-basen for main...sha (udeladt = ukendt merge-base).
// mainChanged = filer main har aendret mellem baserne (udeladt = ukendt).
const ghDiffs = (diffs, bases = {}, mainChanged) => (args) => {
  if (mainChanged && /compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}$/.test(String(args[1]))) {
    return JSON.stringify({ files: mainChanged.map((filename) => ({ filename, status: 'modified' })) });
  }
  const m = /compare\/main\.\.\.([0-9a-f]+)$/.exec(String(args[1]));
  if (!m || !(m[1] in diffs)) throw new Error(`uventet gh: ${args.join(' ')}`);
  const d = diffs[m[1]];
  const files = Object.entries(d).map(([filename, patch]) => ({ filename, status: 'modified', patch }));
  return JSON.stringify(bases[m[1]] ? { merge_base_commit: { sha: bases[m[1]] }, files } : { files });
};
// Filindhold pr. (sti, sha); mangler = null (filen findes ikke).
const contentsOf = (c) => (path, sha) => c[`${path}@${sha}`] ?? null;
const BASE_A = 'e'.repeat(40);
const BASE_B = 'f'.repeat(40);
const prFiles = [{ path: 'frontend/src/a.tsx' }, { path: 'scripts/b.mjs' }];

test('FOER/EFTER review-P1: update-branch fra main (andre hunk-linjenumre) bevarer go', () => {
  const tsx = 'frontend/src/a.tsx';
  const pn = 'frontend/src/pages/PatchNotesPage.jsx';
  const atA = { [tsx]: '@@ -4,2 +4,2 @@\n-x\n+y', [pn]: '@@ -5 +5 @@\n+note A' };
  // Efter update-branch: main har indsat linjer oeverst i begge filer; PR'ens egne aendringer er de samme.
  const atB = { [tsx]: '@@ -6,2 +6,2 @@\n-x\n+y', [pn]: '@@ -9 +9 @@\n+note A', 'scripts/b.test.mjs': '@@\n+z' };
  const c = {
    [`${tsx}@${BASE_A}`]: 'a\nb\nc\nx\nk\n', [`${tsx}@${A}`]: 'a\nb\nc\ny\nk\n',
    [`${tsx}@${BASE_B}`]: 'm1\nm2\na\nb\nc\nx\nk\n', [`${tsx}@${B}`]: 'm1\nm2\na\nb\nc\ny\nk\n',
    [`${pn}@${BASE_A}`]: '1\n2\n3\n4\n', [`${pn}@${A}`]: '1\n2\n3\n4\nnote A\n',
    [`${pn}@${BASE_B}`]: '0\n0\n0\n0\n1\n2\n3\n4\n', [`${pn}@${B}`]: '0\n0\n0\n0\n1\n2\n3\n4\nnote A\n',
  };
  const f = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs({ [A]: atA, [B]: atB }, { [A]: BASE_A, [B]: BASE_B }), fetchContent: contentsOf(c) });
  // Kun den nye testfil er aendret; den kan baeres over.
  assert.deepEqual(f(A, B), ['scripts/b.test.mjs']);
  assert.equal(evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: f }).code, 'carried');
});

// Codex P1 9/12: samme patch-tekst flyttet til et andet sted med identisk kontekst.
test('FOER/EFTER flyttet aendring: samme tekst et andet sted i filen ugyldiggoer go', () => {
  const json = 'frontend/public/locales/en/x.json';
  const ctx = ' {\n-  "t": "Old"\n+  "t": "New"\n }';
  const atA = { [json]: `@@ -2,3 +2,3 @@\n${ctx}` };
  const atB = { [json]: `@@ -12,3 +12,3 @@\n${ctx}` };
  // FOER: linjenumrene blev smidt vaek, saa de to patches var ens ([] = go baaret over).
  // EFTER, samme merge-base: linjenumrene skal vaere ens, ellers er aendringen flyttet.
  const noFetch = () => { throw new Error('maa ikke hentes'); };
  const same = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs({ [A]: atA, [B]: atB }, { [A]: BASE_A, [B]: BASE_A }), fetchContent: noFetch });
  assert.deepEqual(same(A, B), [json]);
  assert.equal(evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: same }).code, 'stale');
  // EFTER, ny merge-base: main forklarer ikke flytningen (fletningen giver ikke to-indholdet).
  const sec = (t1, t2) => `{\n  "t": "${t1}"\n}\n${'pad\n'.repeat(8)}{\n  "t": "${t2}"\n}\n`;
  const c = {
    [`${json}@${BASE_A}`]: sec('Old', 'Old'), [`${json}@${A}`]: sec('New', 'Old'),
    [`${json}@${BASE_B}`]: `top\n${sec('Old', 'Old')}`, [`${json}@${B}`]: `top\n${sec('Old', 'New')}`,
  };
  const moved = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs({ [A]: atA, [B]: atB }, { [A]: BASE_A, [B]: BASE_B }), fetchContent: contentsOf(c) });
  assert.deepEqual(moved(A, B), [json]);
  // Kontrol: samme indhold, hvor main kun har indsat "top", baeres over.
  const ok = { ...c, [`${json}@${B}`]: `top\n${sec('New', 'Old')}` };
  const shifted = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs({ [A]: atA, [B]: { [json]: `@@ -3,3 +3,3 @@\n${ctx}` } }, { [A]: BASE_A, [B]: BASE_B }), fetchContent: contentsOf(ok) });
  assert.deepEqual(shifted(A, B), []);
  // Ukendt merge-base eller hentefejl = aendret (fail-closed).
  assert.deepEqual(makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs({ [A]: atA, [B]: atB }) })(A, B), [json]);
  const boom = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs({ [A]: atA, [B]: atB }, { [A]: BASE_A, [B]: BASE_B }), fetchContent: () => { throw new Error('500'); } });
  assert.deepEqual(boom(A, B), [json]);
});

// Uafhaengigt review af 0f229eb, fund 1 og 2.
test('FOER/EFTER identiske linjenumre efter update-branch: main har aendret filen, indholdet afgoer', () => {
  const json = 'frontend/public/locales/en/x.json';
  const patch = '@@ -2,3 +2,3 @@\n {\n-  "t": "Old"\n+  "t": "New"\n }';
  const blk = (t) => `{\n  "t": "${t}"\n}\n`;
  // Main sletter blok S1, saa en identisk blok S2 rykker op paa S1's linjenumre; PR'en
  // lander nu paa S2 (anden placering, byte-identisk patch).
  const c = {
    [`${json}@${BASE_A}`]: `x\n${blk('Old')}${blk('Old')}`, [`${json}@${A}`]: `x\n${blk('New')}${blk('Old')}`,
    [`${json}@${BASE_B}`]: `x\n${blk('Old')}`, [`${json}@${B}`]: `x\n${blk('New')}`,
  };
  const diffs = { [A]: { [json]: patch }, [B]: { [json]: patch } };
  const bases = { [A]: BASE_A, [B]: BASE_B };
  // Her forklarer main faktisk resultatet (S1 slettet, aendringen bevaret): same.
  const f = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs(diffs, bases, [json]), fetchContent: contentsOf(c) });
  assert.deepEqual(f(A, B), []);
  // Forfatteren flytter aendringen til en anden blok: patchen er byte-identisk, indholdet ikke.
  const moved = { ...c, [`${json}@${BASE_B}`]: `x\n${blk('Old')}${blk('Old')}${blk('Old')}`, [`${json}@${B}`]: `x\n${blk('Old')}${blk('New')}${blk('Old')}` };
  const g = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs(diffs, bases, [json]), fetchContent: contentsOf(moved) });
  assert.deepEqual(g(A, B), [json]);
  // Filen er urort af main: identiske linjenumre er nok, og intet hentes.
  const noFetch = () => { throw new Error('maa ikke hentes'); };
  assert.deepEqual(makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs(diffs, bases, ['andet.js']), fetchContent: noFetch })(A, B), []);
  // Ukendt liste over mains aendringer = indholdet afgoer (her fejler hentningen: aendret).
  assert.deepEqual(makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs(diffs, bases), fetchContent: noFetch })(A, B), [json]);
});

test('FOER/EFTER 404 paa PR-siden er en fejl, ikke en tom fil', () => {
  const json = 'frontend/public/locales/en/x.json';
  const diffs = { [A]: { [json]: '@@ -2 +2 @@\n+a' }, [B]: { [json]: '@@ -3 +3 @@\n+a' } };
  // FOER: alle fire hentninger 404 -> '' -> merge('', '', '') === '' -> same.
  const f = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs(diffs, { [A]: BASE_A, [B]: BASE_B }, [json]), fetchContent: () => null });
  assert.deepEqual(f(A, B), [json]);
});

test('PR\'ens egen spillervendte aendring mellem to hoveder taeller; tilfoejet fil ogsaa', () => {
  const atA = { 'frontend/src/a.tsx': '@@\n+y' };
  const atB = { 'frontend/src/a.tsx': '@@\n+y2', 'frontend/public/locales/da/x.json': '@@\n+"k": "v"' };
  const f = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs({ [A]: atA, [B]: atB }) });
  assert.deepEqual(f(A, B), ['frontend/public/locales/da/x.json', 'frontend/src/a.tsx']);
});

test('ukendt = null: gh-fejl, 300 filer, filliste >= 100, patch mangler = aendret', () => {
  assert.equal(makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: () => { throw new Error('404'); } })(A, B), null);
  const big = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`f${i}`, '+']));
  assert.equal(makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghDiffs({ [A]: big, [B]: {} }) })(A, B), null);
  const many = Array.from({ length: 100 }, (_, i) => ({ path: `f${i}` }));
  assert.equal(makePlayerFacingChanged({ repo: 'o/r', prFiles: many, gh: ghDiffs({ [A]: {}, [B]: {} }) })(A, B), null);
  const noPatch = (args) => JSON.stringify({ files: [{ filename: 'frontend/src/a.png', status: 'modified' }] });
  assert.deepEqual(makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: noPatch })(A, B), ['frontend/src/a.png']);
});

test('checkPr: kun spillervendte ejer-go-PR\'er kraever markoer; hovedet skal vaere det pinnede', () => {
  const ui = { headRefOid: B, files: [{ path: 'frontend/src/a.tsx' }], comments: [comment(mk(A))] };
  const owner = { category: 'ejer-go' };
  assert.equal(checkPr({ pr: ui, repo: 'NicolaiDolmer/r', head: A, classification: owner }).code, 'moved');
  assert.equal(checkPr({ pr: ui, repo: 'NicolaiDolmer/r', classification: { category: 'd' } }).code, 'not-owner-go');
  const ops = { ...ui, files: [{ path: 'scripts/x.mjs' }] };
  assert.equal(checkPr({ pr: ops, repo: 'NicolaiDolmer/r', classification: owner }).code, 'not-player-facing');
  const stale = checkPr({ pr: ui, repo: 'NicolaiDolmer/r', head: B, classification: owner, gh: ghDiffs({ [A]: { 'frontend/src/a.tsx': '+1' }, [B]: { 'frontend/src/a.tsx': '+2' } }) });
  assert.equal(stale.code, 'stale');
  const unknownFiles = { ...ui, files: [] };
  assert.equal(checkPr({ pr: unknownFiles, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs({}) }).code, 'unknown');
});

test('parseArgs', () => {
  assert.throws(() => parseArgs([]));
  assert.throws(() => parseArgs(['--pr', '1', '--head', 'kort']));
  assert.equal(parseArgs(['--pr', '9305', '--head', A]).head, A);
});

// Dirigent-review runde 2: toget maa ikke baere et go over en ikke-spillervendt aendring.
test('FOER/EFTER toget: migration med go paa A og DROP TABLE paa B kraever markoer paa B', () => {
  const migration = { headRefOid: B, files: [{ path: 'database/migrations/20261208_drop.sql' }], comments: [comment(mk(A))] };
  const owner = { category: 'ejer-go' };
  // FOER (runde 1): evaluateOwnerGo med diff-viden saa ingen spillervendte filer -> go baaret med.
  assert.equal(hasOwnerMergeApproval(migration.comments, { headSha: B, ownerLogin: 'NicolaiDolmer', playerFacingChanged: () => [] }), true);
  // EFTER: toget bruger checkPr; ikke spillervendt -> markoer paa praecis HEAD.
  const ownerGo = checkPr({ pr: migration, repo: 'NicolaiDolmer/r', classification: owner, gh: never });
  assert.equal(ownerGo.code, 'not-player-facing');
  assert.equal(ownerGoApproved(migration, { ownerLogin: 'NicolaiDolmer', ownerGo }), false);
  const onHead = { ...migration, comments: [comment(mk(A)), comment(mk(B))] };
  assert.equal(ownerGoApproved(onHead, { ownerLogin: 'NicolaiDolmer', ownerGo }), true);
});

test('checkPr: PR fra en fork kraever ejer-markoer paa hovedet, uanset kategori og filer', () => {
  const pr = { headRefOid: A, isCrossRepository: true, files: [{ path: 'docs/x.md' }], comments: [] };
  const run = (over = {}, classification = { category: 'c' }) => checkPr({ pr: { ...pr, ...over }, repo: 'NicolaiDolmer/r', classification, gh: () => { throw new Error('intet opslag'); } });
  assert.equal(run().code, 'fork');
  assert.equal(run({}, { category: 'ejer-go' }).code, 'fork');
  assert.equal(run({ comments: [comment(mk(B))] }).code, 'fork', 'markoer paa et andet hoved taeller ikke');
  assert.equal(run({ comments: [comment(mk(A))] }).valid, true);
  assert.equal(run({ isCrossRepository: false }).code, 'not-owner-go');
});

test('toget: spillervendt PR foelger checkPr (stale = nej, review-daekket CSS = ja)', () => {
  const ui = { headRefOid: B, files: [{ path: 'frontend/src/a.css' }], comments: [comment(mk(A))] };
  const owner = { category: 'ejer-go' };
  const diffs = { [A]: { 'frontend/src/a.css': '+1' }, [B]: { 'frontend/src/a.css': '+2' } };
  const stale = checkPr({ pr: ui, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(diffs) });
  assert.equal(ownerGoApproved(ui, { ownerLogin: 'NicolaiDolmer', ownerGo: stale }), false);
  const reviewed = { ...ui, comments: [...ui.comments, review(B, `${A.slice(0, 8)}..${B.slice(0, 8)}`)] };
  const ok = checkPr({ pr: reviewed, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(diffs) });
  assert.equal(ownerGoApproved(reviewed, { ownerLogin: 'NicolaiDolmer', ownerGo: ok }), true);
  // Uden ownerGo (ingen filliste): kun markoer paa HEAD.
  assert.equal(ownerGoApproved(ui, { ownerLogin: 'NicolaiDolmer' }), false);
});

// Dirigent-review 9/12: blandet PR (UI + migration).
test('FOER/EFTER blandet PR: go paa A, B aendrer kun migrationen til DROP TABLE = ugyldigt (koe og tog)', () => {
  const files = [{ path: 'frontend/src/a.tsx' }, { path: 'database/migrations/20261209_x.sql' }];
  const mixed = { headRefOid: B, files, comments: [comment(mk(A))] };
  const owner = { category: 'ejer-go' };
  const diffs = {
    [A]: { 'frontend/src/a.tsx': '+ui', 'database/migrations/20261209_x.sql': '+alter table x add column y int;' },
    [B]: { 'frontend/src/a.tsx': '+ui', 'database/migrations/20261209_x.sql': '+drop table x;' },
  };
  const v = checkPr({ pr: mixed, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(diffs) });
  assert.equal(v.valid, false);
  assert.equal(v.code, 'stale');
  assert.deepEqual(v.files, ['database/migrations/20261209_x.sql']);
  assert.match(v.reason, /ud over tests\/docs\/CI; ejeren skal give nyt go/);
  assert.equal(ownerGoApproved(mixed, { ownerLogin: 'NicolaiDolmer', ownerGo: v }), false);
  // Review-undtagelsen hjaelper ikke: migration er aldrig "kun UI".
  const reviewed = { ...mixed, comments: [...mixed.comments, review(B, `${A.slice(0, 8)}..${B.slice(0, 8)}`)] };
  assert.equal(checkPr({ pr: reviewed, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(diffs) }).valid, false);
  // Nyt go paa B (uden foer/efter, da UI er uaendret) gaelder.
  const fresh = { ...mixed, comments: [comment(mk(A)), comment(mk(B))] };
  assert.equal(checkPr({ pr: fresh, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(diffs) }).valid, true);
  // Kun update-branch/tests: go baeres stadig med.
  const same = { [A]: diffs[A], [B]: { ...diffs[A], 'scripts/x.test.mjs': '+t' } };
  assert.equal(checkPr({ pr: mixed, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(same) }).code, 'carried');
});

test('isCarryable: kun tests, docs og CI (ikke spillertekst, release/ops eller migration)', () => {
  for (const p of ['scripts/x.test.mjs', 'frontend/src/a.test.jsx', 'docs/x.md', '.github/workflows/ci.yml', 'scripts/hooks/x.sh']) assert.ok(isCarryable(p), p);
  for (const p of ['backend/routes/auction.js', 'database/migrations/x.sql', 'database/seed.json', 'scripts/x.mjs', 'frontend/src/a.css',
    'docs/TONE_OF_VOICE.md', '.github/workflows/auto-migrate.yml', 'backend/railway.json']) assert.ok(!isCarryable(p), p);
});

// Dirigent-review 9/12, probe P4: allowlist i stedet for denylist.
test('FOER/EFTER P4: CSS + backend-rute, B aendrer kun ruten = ugyldigt (koe og tog)', () => {
  const files = [{ path: 'frontend/src/a.css' }, { path: 'backend/routes/auction.js' }];
  const pr = { headRefOid: B, files, comments: [comment(mk(A))] };
  const owner = { category: 'ejer-go' };
  const diffs = {
    [A]: { 'frontend/src/a.css': '+.x{}', 'backend/routes/auction.js': '+router.get(a)' },
    [B]: { 'frontend/src/a.css': '+.x{}', 'backend/routes/auction.js': '+router.post(b)' },
  };
  const v = checkPr({ pr, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(diffs) });
  assert.equal(v.code, 'stale');
  assert.deepEqual(v.files, ['backend/routes/auction.js']);
  assert.equal(ownerGoApproved(pr, { ownerLogin: 'NicolaiDolmer', ownerGo: v }), false);
  // Review-undtagelsen daekker kun UI, ikke backend.
  const reviewed = { ...pr, comments: [...pr.comments, review(B, `${A.slice(0, 8)}..${B.slice(0, 8)}`)] };
  assert.equal(checkPr({ pr: reviewed, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(diffs) }).code, 'stale');
  // Kun CSS + test aendret, review paa deltaet: baeres over.
  const cssDiffs = { [A]: diffs[A], [B]: { ...diffs[A], 'frontend/src/a.css': '+.y{}', 'frontend/src/a.test.jsx': '+t' } };
  assert.equal(checkPr({ pr: reviewed, repo: 'NicolaiDolmer/r', classification: owner, gh: ghDiffs(cssDiffs) }).code, 'carried-reviewed');
});

test('ren backend-aendring efter go = ugyldigt; kun tests/docs/CI = baaret med', () => {
  const go = (files) => evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: () => files }).code;
  assert.equal(go(['backend/lib/auctionEngine.js']), 'stale');
  assert.equal(go(['scripts/x.mjs']), 'stale');
  assert.equal(go(['backend/tests/x.test.js', 'docs/a.md', '.github/workflows/ci.yml']), 'carried');
});

// Dirigent-review 9/12, runde 5.
test('FOER/EFTER omdoebning: backend/lib/auction.js -> backend/test/auction.js baeres ikke over', () => {
  const gh = (args) => {
    const sha = /compare\/main\.\.\.([0-9a-f]+)$/.exec(String(args[1]))[1];
    const files = sha === A
      ? [{ filename: 'frontend/src/a.css', status: 'modified', patch: '+.x{}' }]
      : [{ filename: 'frontend/src/a.css', status: 'modified', patch: '+.x{}' },
        { filename: 'backend/test/auction.js', previous_filename: 'backend/lib/auction.js', status: 'renamed', patch: '' }];
    return JSON.stringify({ files });
  };
  const f = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh });
  assert.deepEqual(f(A, B), ['backend/lib/auction.js', 'backend/test/auction.js']);
  const v = evaluateOwnerGo({ headSha: B, markers: [{ sha: A, body: '' }], playerFacingChanged: f });
  assert.equal(v.code, 'stale');
  assert.deepEqual(v.files, ['backend/lib/auction.js']);
});

test('isTestFile: under frontend/src og backend/lib taeller kun *.test.*/*.spec.*', () => {
  for (const p of ['frontend/src/test/helpers.js', 'frontend/src/tests/x.jsx', 'frontend/src/e2e/run.js', 'backend/lib/test/auction.js', 'backend/lib/__tests__/x.js']) {
    assert.equal(isTestFile(p), false, p);
    assert.equal(isCarryable(p), false, p);
  }
  for (const p of ['frontend/src/test/a.test.jsx', 'backend/lib/x.spec.mjs', 'backend/test/auction.js', 'frontend/e2e/x.spec.ts', 'scripts/tests/x.mjs']) {
    assert.equal(isTestFile(p), true, p);
  }
});
