import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkHistory, checkLegacyModule } from './check-patch-notes-history.mjs';
import { numberFragments, releasedVersionsLocal } from './patch-notes-number.mjs';
import { LEGACY_SHIM_SOURCE, readReleased } from '../frontend/src/data/patch-notes/store.mjs';

const entry = (version, title = 'A ring of riders') => ({ version, date: '2026-10-01', changes: [{ en: { title, body: 'History' } }] });

test('published prose cannot be rewritten by a class codemod', () => {
  assert.match(checkHistory([entry('1.0')], [entry('1.0', 'A ring-3 of riders')]).join(), /1\.0/);
});

test('new versions must be newer than the published top; object key order is harmless', () => {
  const old = entry('1.0');
  assert.deepEqual(checkHistory([old], [entry('1.1'), old]), []);
  assert.deepEqual(checkHistory([old], [{ changes: old.changes, date: old.date, version: old.version }]), []);
  assert.match(checkHistory([entry('1.2'), old], [entry('1.2'), entry('1.1'), old]).join(), /1\.1 must be newer than the published 1\.2/);
});

test('deletion and duplicate versions fail', () => {
  const base = [entry('1.1'), entry('1.0')];
  for (const entries of [[], [base[0]], [base[0], base[0], base[1]]]) {
    assert.ok(checkHistory(base, entries).length);
  }
});

test('corrections require a standalone version-specific audit marker and reason', () => {
  const before = [entry('1.0')];
  const after = [entry('1.0', 'Correction')];
  assert.deepEqual(checkHistory(before, after, '[patch-history-correction:1.0] Reason: issue #123 approved correction'), []);
  for (const message of ['', 'quoted [patch-history-correction:1.0] Reason: issue #123', '[patch-history-correction:1.1] Reason: issue #123', '[patch-history-correction:1.0]']) {
    assert.ok(checkHistory(before, after, message).length);
  }
  assert.ok(checkHistory(before, [], '[patch-history-correction:1.0] Reason: issue #123').length);
});

test('the legacy module may only be the store reader; executable additions fail', () => {
  assert.deepEqual(checkLegacyModule(LEGACY_SHIM_SOURCE), []);
  assert.deepEqual(checkLegacyModule(readFileSync(new URL('../frontend/src/data/patchNotes.js', import.meta.url), 'utf8')), []);
  for (const tail of [
    'PATCHES[0].changes[0].en.body="Changed";',
    'PATCHES.push({version:"2.0"});',
    'export default [];',
    'export const other = [];',
  ]) assert.ok(checkLegacyModule(LEGACY_SHIM_SOURCE + tail).length, tail);
  assert.ok(checkLegacyModule('export const PATCHES = [];\n').length);
  assert.ok(checkLegacyModule(null).length);
});

test('#8346: the merge train numbering adds new files on top of the real history', () => {
  const real = readReleased();
  const fragment = { changes: [{ category: 'fixed', audience: 'player', rollout: 'live', en: { title: 'T', body: 'B' }, refs: [8346] }] };
  const { files } = numberFragments(releasedVersionsLocal(), [
    { path: 'frontend/src/data/patch-notes/pending/a.json', order: 0, date: '2026-11-17', data: fragment },
    { path: 'frontend/src/data/patch-notes/pending/b.json', order: 1, date: '2026-11-17', data: fragment },
  ]);
  const added = files.map((f) => JSON.parse(f.text));
  assert.deepEqual(checkHistory(real, [...added, ...real]), []);
});
