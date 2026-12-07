// #7866: advarslen før låsning (ren regel). Ejer 5/12: kun "Ikke gemt" tæller.
import test from "node:test";
import assert from "node:assert/strict";
import { LOCK_WARNING_WINDOW_MS, inLockWarningWindow, minutesToLock, showLockWarning } from "./lockWarning7866.ts";

const NOW = Date.UTC(2026, 11, 5, 12, 32);
const MIN = 60 * 1000;

test("#7866: vinduet er de sidste 30 min før låsning", () => {
  assert.equal(LOCK_WARNING_WINDOW_MS, 30 * MIN);
  assert.equal(inLockWarningWindow(NOW + 31 * MIN, NOW), false);
  assert.equal(inLockWarningWindow(NOW + 30 * MIN, NOW), true);
  assert.equal(inLockWarningWindow(new Date(NOW + 28 * MIN), NOW), true);
  assert.equal(inLockWarningWindow(NOW, NOW), false, "låst");
  assert.equal(inLockWarningWindow(NOW - MIN, NOW), false, "kører");
  assert.equal(inLockWarningWindow(null, NOW), false, "ukendt låsetid");
});

test("#7866: kun Ikke gemt advarer; Standardplan og Gemt gør ikke (ejer 5/12)", () => {
  const locksAt = NOW + 28 * MIN;
  assert.equal(showLockWarning({ locksAt, nowMs: NOW, planState: "not_saved" }), true);
  assert.equal(showLockWarning({ locksAt, nowMs: NOW, planState: "default" }), false);
  assert.equal(showLockWarning({ locksAt, nowMs: NOW, planState: "saved" }), false);
  assert.equal(showLockWarning({ locksAt, nowMs: NOW, planState: null }), false, "ukendt tilstand");
  assert.equal(showLockWarning({ locksAt: NOW + 55 * MIN, nowMs: NOW, planState: "not_saved" }), false, "for tidligt");
});

test("#7866: minutter til låsning rundes op og er mindst 1", () => {
  assert.equal(minutesToLock(NOW + 28 * MIN, NOW), 28);
  assert.equal(minutesToLock(NOW + 27 * MIN + 1000, NOW), 28);
  assert.equal(minutesToLock(NOW + 5000, NOW), 1);
});
