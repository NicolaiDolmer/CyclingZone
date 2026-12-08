import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alreadyWarned, evaluateOwnerGo, hasBeforeAfterEvidence, isPlayerFacing, ownerMarkers, staleCommentBody } from './lib/owner-go-sha.mjs';
import { checkPr, makePlayerFacingChanged, parseArgs } from './owner-go-check.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const mk = (sha, extra = '') => `${extra}\n<!-- merge-autotrain: ejer-merge sha=${sha} -->`;
const comment = (body, login = 'NicolaiDolmer', at = '2026-12-08T10:00:00Z') => ({ body, author: { login }, createdAt: at });

test('isPlayerFacing: de fire spillervendte omraader', () => {
  for (const p of ['frontend/src/pages/X.tsx', 'frontend/public/locales/da/riders.json', 'backend/data/help.json', 'frontend/src/pages/PatchNotesPage.jsx']) assert.ok(isPlayerFacing(p), p);
  for (const p of ['backend/routes/x.js', 'scripts/x.mjs', 'docs/help.md', 'frontend/e2e/x.spec.ts']) assert.ok(!isPlayerFacing(p), p);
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

test('stale-kommentar: dansk, filer, idempotens pr. markoer og hoved', () => {
  const verdict = { markerSha: A, files: ['frontend/src/a.tsx'] };
  const body = staleCommentBody({ verdict, headSha: B });
  assert.match(body, /Ejer-go gælder ikke længere/);
  assert.match(body, /`frontend\/src\/a\.tsx`/);
  assert.equal(alreadyWarned([{ body }], A, B), true);
  assert.equal(alreadyWarned([{ body }], A, C), false);
});

const ghCompare = (files) => (args) => {
  if (String(args[1]).includes('/compare/')) return JSON.stringify({ files: files.map((filename) => ({ filename })) });
  throw new Error(`uventet gh: ${args.join(' ')}`);
};

test('makePlayerFacingChanged: kun PR\'ens egne spillervendte filer; fejl og afkortning = null', () => {
  const prFiles = [{ path: 'frontend/src/a.tsx' }, { path: 'scripts/b.mjs' }];
  const f = makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghCompare(['frontend/src/a.tsx', 'scripts/b.mjs', 'frontend/src/fra-main.tsx']) });
  assert.deepEqual(f(A, B), ['frontend/src/a.tsx']);
  assert.equal(makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: () => { throw new Error('404'); } })(A, B), null);
  assert.equal(makePlayerFacingChanged({ repo: 'o/r', prFiles, gh: ghCompare(Array.from({ length: 300 }, (_, i) => `f${i}`)) })(A, B), null);
  const many = Array.from({ length: 100 }, (_, i) => ({ path: `f${i}` }));
  assert.equal(makePlayerFacingChanged({ repo: 'o/r', prFiles: many, gh: ghCompare([]) })(A, B), null);
});

test('checkPr: kun spillervendte ejer-go-PR\'er kraever markoer; hovedet skal vaere det pinnede', () => {
  const ui = { headRefOid: B, files: [{ path: 'frontend/src/a.tsx' }], comments: [comment(mk(A))] };
  const owner = { category: 'ejer-go' };
  assert.equal(checkPr({ pr: ui, repo: 'NicolaiDolmer/r', head: A, classification: owner }).code, 'moved');
  assert.equal(checkPr({ pr: ui, repo: 'NicolaiDolmer/r', classification: { category: 'd' } }).code, 'not-owner-go');
  const ops = { ...ui, files: [{ path: 'scripts/x.mjs' }] };
  assert.equal(checkPr({ pr: ops, repo: 'NicolaiDolmer/r', classification: owner }).code, 'not-player-facing');
  const stale = checkPr({ pr: ui, repo: 'NicolaiDolmer/r', head: B, classification: owner, gh: ghCompare(['frontend/src/a.tsx']) });
  assert.equal(stale.code, 'stale');
  const unknownFiles = { ...ui, files: [] };
  assert.equal(checkPr({ pr: unknownFiles, repo: 'NicolaiDolmer/r', classification: owner, gh: ghCompare([]) }).code, 'unknown');
});

test('parseArgs', () => {
  assert.throws(() => parseArgs([]));
  assert.throws(() => parseArgs(['--pr', '1', '--head', 'kort']));
  assert.equal(parseArgs(['--pr', '9305', '--head', A]).head, A);
});
