import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStudy } from './study.mjs';

test('builds a reproducible 10×10 portrait study', () => {
  const riders = makeStudy();
  assert.deepEqual(makeStudy(), riders);
  assert.equal(riders.length, 100);
  assert.equal(new Set(riders.map(rider => rider.id)).size, 100);
  const nations = Map.groupBy(riders, rider => rider.country);
  assert.equal(nations.size, 10);
  for (const [country, group] of nations) {
    assert.match(country, /^[a-z]{2}$/);
    assert.equal(group.length, 10);
    assert.deepEqual(new Set(group.map(rider => rider.gear)), new Set(['cap', 'helmet']));
    assert.equal(new Set(group.map(rider => rider.faceWidth)).size, 10);
    assert.ok(new Set(group.map(rider => rider.skin[0])).size >= 3);
    assert.ok(new Set(group.map(rider => rider.hair[0])).size >= 2);
  }
  for (const kit of ['leader', 'points', 'mountains', 'champion']) {
    assert.ok(riders.some(rider => rider.kit.pattern === kit), kit);
  }
});
