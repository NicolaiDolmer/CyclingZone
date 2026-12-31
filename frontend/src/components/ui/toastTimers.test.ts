import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createToastTimers } from "./toastTimers.ts";

const DURATION = 4000;

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const closed: string[] = [];
  const timers = createToastTimers();
  const sync = (ids: string[]) => timers.sync(ids, DURATION, (id) => closed.push(id));
  return { closed, timers, sync, tick: (ms: number) => t.mock.timers.tick(ms) };
}

test("to beskeder forskudt i tid lukker hver til deres egen tid", (t) => {
  const { closed, sync, tick } = setup(t);
  sync(["a"]);
  tick(3000);
  sync(["a", "b"]);
  tick(999);
  assert.deepEqual(closed, []);
  tick(1);
  assert.deepEqual(closed, ["a"]);
  sync(["b"]);
  tick(2999);
  assert.deepEqual(closed, ["a"]);
  tick(1);
  assert.deepEqual(closed, ["a", "b"]);
});

test("en ny render med samme liste starter ikke uret forfra", (t) => {
  const { closed, sync, tick } = setup(t);
  sync(["a"]);
  tick(3000);
  sync(["a"]);
  tick(1000);
  assert.deepEqual(closed, ["a"]);
  sync(["a"]);
  tick(DURATION);
  assert.deepEqual(closed, ["a"]);
});

test("en lukket besked rydder sit ur, og samme id får et nyt", (t) => {
  const { closed, sync, tick } = setup(t);
  sync(["a"]);
  tick(3000);
  sync([]);
  sync(["a"]);
  tick(1000);
  assert.deepEqual(closed, []);
  tick(3000);
  assert.deepEqual(closed, ["a"]);
});

test("forlades siden, lukker intet ur bagefter, og et nyt sync starter igen", (t) => {
  const { closed, timers, sync, tick } = setup(t);
  sync(["a", "b"]);
  timers.clear();
  tick(DURATION);
  assert.deepEqual(closed, []);
  sync(["a"]);
  tick(DURATION);
  assert.deepEqual(closed, ["a"]);
});

test("ToastViewport bruger et ur pr. besked og rydder dem kun ved unmount", () => {
  const src = readFileSync(new URL("./Toast.jsx", import.meta.url), "utf8");
  assert.match(src, /createToastTimers\(\)/);
  assert.match(src, /\.sync\(/);
  assert.match(src, /useEffect\(\(\) => \(\) => timersRef\.current\?\.clear\(\), \[\]\)/);
  assert.doesNotMatch(src, /setTimeout/);
});
