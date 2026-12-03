import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcileIdeaQueue, voteQueuePageSize } from './roadmapVoteQueue.ts';

const rows = Array.from({ length: 42 }, (_, i) => ({ id: `i${i}` }));
const ids = (items: { id: string }[]) => items.map(({ id }) => id);

test('starts at ten, grows in tens and never shows more than thirty', () => {
  assert.deepEqual([0, 10, 20, 30, 99].map(voteQueuePageSize), [10, 10, 20, 30, 30]);
  for (const n of [10, 20, 30, 99]) assert.equal(reconcileIdeaQueue([], rows, n).length, Math.min(n, 30));
  assert.deepEqual(reconcileIdeaQueue([], [], 10), []);
});

test('confirmed answers replace exactly one row at the end; pending rows stay in place', () => {
  const previous = ids(rows.slice(0, 10));
  assert.deepEqual(ids(reconcileIdeaQueue(previous, rows, 10)), previous);
  const reordered = [rows[40], ...rows.slice(0, 40), rows[41]];
  assert.deepEqual(ids(reconcileIdeaQueue(previous, reordered, 10)), previous);
  const answered = rows.filter(r => r.id !== 'i3');
  assert.deepEqual(ids(reconcileIdeaQueue(previous, answered, 10)), [...previous.filter(id => id !== 'i3'), 'i10']);
});

test('explicit reveal of an out-of-window card takes one slot, not a thirty-first card', () => {
  const initial = ids(rows.slice(0, 30));
  const out = reconcileIdeaQueue(initial, rows, 30, 'i40');
  assert.deepEqual(ids(out), [...initial.slice(0, 29), 'i40']);
  assert.deepEqual(ids(reconcileIdeaQueue(initial, rows, 30, 'i4')), initial);
  assert.equal(reconcileIdeaQueue(initial, rows, 30, 'missing').length, 30);
  assert.equal(reconcileIdeaQueue([], [...rows, ...rows], 30).length, 30);
});
