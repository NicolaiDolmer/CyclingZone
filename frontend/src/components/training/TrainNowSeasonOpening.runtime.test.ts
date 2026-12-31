// #9704: the page is open while the season cutover keeps training closed. The button must come
// back by itself when the new season is open, and the page must stop asking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import * as state from './TrainNowState.ts';

const source = stripTypeScriptTypes(readFileSync(new URL('./TrainNowClient.ts', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?from\s+"[^"]+";\s*/gm, '').replaceAll('export ', '');
const flush = async () => { for (let n = 0; n < 40; n++) await Promise.resolve(); };

/** The hook with working state, effects and cleanups, and timers the test fires itself. */
async function mount(answers: Array<Record<string, unknown> | null>) {
  const slots: unknown[] = [];
  const effects: Array<{ deps: unknown[]; cleanup?: (() => void) | void }> = [];
  const timers = new Map<number, { fn: () => unknown; ms: number }>();
  let cursor = 0, effectCursor = 0, timerId = 0, dirty = false, refreshes = 0, asked = 0;
  const add = (fn: () => unknown, ms: number) => { timers.set(++timerId, { fn, ms }); return timerId; };
  const clear = (id: number) => { timers.delete(id); };
  const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const memo = (make: () => unknown, deps: unknown[]) => {
    const i = cursor++; const held = slots[i] as { deps: unknown[]; value: unknown } | undefined;
    if (!held || !same(held.deps, deps)) slots[i] = { deps, value: make() };
    return (slots[i] as { value: unknown }).value;
  };
  const pending: Array<() => void> = [];
  const hook = runInNewContext(`${source}\nuseTrainNow`, {
    ...state, AbortController, DOMException, setInterval: add, clearInterval: clear, setTimeout: add, clearTimeout: clear,
    useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
    useRef: (value: unknown) => memo(() => ({ current: value }), []),
    useState: (initial: unknown) => {
      const i = cursor++; if (!(i in slots)) slots[i] = initial;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (p: unknown) => unknown)(slots[i]) : next; dirty = true; }];
    },
    useEffect: (fn: () => (() => void) | void, deps: unknown[]) => {
      const i = effectCursor++; const held = effects[i];
      if (held && same(held.deps, deps)) return;
      pending.push(() => { held?.cleanup?.(); effects[i] = { deps, cleanup: fn() }; });
    },
    authHeaders: async () => ({}),
    apiFetch: async () => {
      asked++;
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      return answer ? { ok: true, status: 200, data: answer } : { ok: false, status: 503, data: null };
    },
  });
  const onSettled = async () => { refreshes++; };
  const now = () => 0;
  let api: { status: state.TrainNowStatus; error: string | null };
  const settle = async () => {
    do { dirty = false; cursor = 0; effectCursor = 0; api = hook({ onSettled, now }); pending.splice(0).forEach((run) => run()); await flush(); } while (dirty);
  };
  await settle();
  const fire = async (ms: number) => { for (const [, timer] of [...timers].filter(([, t]) => t.ms === ms)) { timer.fn(); await flush(); } await settle(); };
  const polls = () => [...timers.values()].filter((timer) => timer.ms === 10_000).length;
  return { status: () => api.status, error: () => api.error, poll: () => fire(10_000), ceiling: () => fire(15 * 60_000), polls, asked: () => asked, refreshes: () => refreshes };
}

const opening = { enabled: true, available: false, reason: 'season_opening', openingSeason: 7, todayRaces: [] };
const open = { enabled: true, available: true, todayRaces: [] };

test('#9704 the button comes back when the season is open, the page refreshes once, and the asking stops', async () => {
  const h = await mount([opening, opening, null, open]);
  assert.equal(h.status().reason, 'season_opening');
  await h.poll();
  await h.poll(); // a failed status read is just tried again
  assert.deepEqual([h.status().reason, h.refreshes(), h.error()], ['season_opening', 0, null]);
  await h.poll();
  assert.deepEqual([h.status().available, h.status().reason, h.refreshes()], [true, null, 1]);
  assert.equal(h.polls(), 0);
});

test('#9704 the asking ends at the ceiling when the cutover stands still', async () => {
  const h = await mount([opening]);
  assert.equal(h.polls(), 1);
  await h.ceiling();
  const asked = h.asked();
  assert.equal(h.polls(), 0);
  await h.poll();
  assert.deepEqual([h.asked(), h.refreshes()], [asked, 0]);
});

test('#9704 an ordinary day asks once and never refreshes by itself', async () => {
  const h = await mount([open]);
  assert.deepEqual([h.polls(), h.asked(), h.refreshes()], [0, 1, 0]);
});
