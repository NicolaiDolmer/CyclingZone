// #8933: the press sends the races the squad can never field with its yes, and a 409 that
// only names such races is answered by the fresh read-only check, not by a question.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import * as state from './TrainNowState.ts';

const source = stripTypeScriptTypes(readFileSync(new URL('./TrainNowClient.ts', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?from\s+"[^"]+";\s*/gm, '').replaceAll('export ', '');

// The hook runs in its own realm: compare plain copies.
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
// #8936 review (AGENTS 16): every test drives the hook's clock; nothing reads wall-clock time.
let clockNow = 0;
const now = () => clockNow;
type Reply = { ok: boolean; status: number; data: unknown };
function harness({ statuses, presses, failStatusAfter = Infinity }: { statuses: unknown[]; presses: Reply[]; failStatusAfter?: number }) {
  clockNow = 0;
  let gets = 0;
  const sent: string[][] = [];
  const states: unknown[] = [];
  let stateIndex = 0;
  const hook = runInNewContext(`${source}\nuseTrainNow`, {
    ...state, AbortController, DOMException,
    useCallback: (fn: unknown) => fn, useRef: (v: unknown) => ({ current: v }),
    useState: (v: unknown) => {
      const i = stateIndex++; states[i] = v;
      return [states[i], (next: unknown) => { states[i] = typeof next === 'function' ? (next as (p: unknown) => unknown)(states[i]) : next; }];
    },
    useEffect: () => {},
    authHeaders: async () => ({}),
    apiFetch: async (_path: string, options: { method?: string; body?: string }) => {
      if (options.method === 'POST') {
        sent.push(JSON.parse(options.body ?? '{}').confirmedShortRaceIds);
        return presses.shift();
      }
      if (++gets > failStatusAfter) return { ok: false, status: 500, data: null };
      return { ok: true, status: 200, data: statuses.length > 1 ? statuses.shift() : statuses[0] };
    },
    setTimeout: () => 0, clearTimeout: () => {},
  });
  const api = hook({ now });
  return { api, sent, status: () => states[0] as state.TrainNowStatus, error: () => states[2] };
}

const base = { enabled: true, available: true, todayRaces: [], instant: false };
const ok: Reply = { ok: true, status: 200, data: { lockedAt: 'x', settledRiderIds: [], afterRaceRiderIds: [] } };
const short = (ids: string[]): Reply => ({
  ok: false, status: 409,
  data: { error: 'short_races_confirm', shortRaces: ids.map((id) => ({ id, name: id, fit: 0, entered: 0, min: 6 })) },
});

test('#8933 the press sends the page check\'s cannot-start races with the yes', async () => {
  const h = harness({ statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: ['u23'] }], presses: [ok] });
  await h.api.reload();
  assert.deepEqual(plain(await h.api.press()), { ok: true });
  assert.deepEqual(plain(h.sent), [['u23']]);
});

test('#8933 a 409 naming only a race the fresh check says can never start is pressed again, once', async () => {
  const h = harness({
    statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: [] }, { ...base, shortRaces: [], cannotStartRaceIds: ['jun'] }],
    presses: [short(['jun']), ok],
  });
  await h.api.reload();
  assert.deepEqual(plain(await h.api.press()), { ok: true });
  assert.deepEqual(plain(h.sent), [[], ['jun']]);
});

test('#8933 a 409 with a race the player must decide asks, and only about that race', async () => {
  const h = harness({
    statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: ['u23'] }],
    presses: [short(['senior', 'u23'])],
  });
  await h.api.reload();
  assert.deepEqual(plain(await h.api.press()), { ok: false, error: 'short_races_confirm' });
  assert.deepEqual(plain(h.sent), [['u23']], 'no second press: the player has a question to answer');
  assert.deepEqual(plain(h.status().shortRaces.map((r) => r.id)), ['senior']);
});

test('#8933 a second 409 after the retry still asks (never loops)', async () => {
  const h = harness({
    statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: [] }, { ...base, shortRaces: [], cannotStartRaceIds: ['jun'] }],
    presses: [short(['jun']), short(['jun'])],
  });
  await h.api.reload();
  assert.deepEqual(plain(await h.api.press()), { ok: false, error: 'short_races_confirm' });
  assert.equal(h.sent.length, 2);
  assert.deepEqual(plain(h.status().shortRaces.map((r) => r.id)), ['jun'], 'never an empty question');
});

test('#8933 a failed check right before the press drops the old cannot-start list (never hides a warning)', async () => {
  const h = harness({ statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: ['jun'] }], presses: [short(['jun'])], failStatusAfter: 1 });
  await h.api.reload();
  assert.equal(await h.api.reload(), null);
  assert.deepEqual(plain(await h.api.press()), { ok: false, error: 'short_races_confirm' });
  assert.deepEqual(plain(h.sent), [[]], 'jun is not sent as answered');
  assert.deepEqual(plain(h.status().shortRaces.map((r) => r.id)), ['jun'], 'the player is asked about jun');
});

test('#8933 the dialog yes carries the cannot-start races too', async () => {
  const h = harness({ statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: ['u23'] }], presses: [ok] });
  await h.api.reload();
  assert.deepEqual(plain(await h.api.press({ confirmedShortRaceIds: ['senior'] })), { ok: true });
  assert.deepEqual(plain(h.sent), [['senior', 'u23']]);
});

test('#8936 review: a check older than 15 s runs again before the press', async () => {
  clockNow = 1_000_000;
  {
    const h = harness({
      statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: ['jun'] }, { ...base, shortRaces: [], cannotStartRaceIds: [] }],
      presses: [ok],
    });
    await h.api.reload();
    clockNow += 60_000;
    assert.deepEqual(plain(await h.api.press({ confirmedShortRaceIds: ['senior'] })), { ok: true });
    assert.deepEqual(plain(h.sent), [['senior']], 'jun now has 6 riders: not sent as answered');
  }
});

test('#8936 review: an older status answer landing after a newer one is ignored', async () => {
  clockNow = 1_000_000;
  {
    const sent: string[][] = [];
    let release: (v: unknown) => void = () => {};
    const slow = new Promise((r) => { release = r; });
    let gets = 0;
    const states: unknown[] = [];
    let i = 0;
    const hook = runInNewContext(`${source}
useTrainNow`, {
      ...state, AbortController, DOMException,
      useCallback: (fn: unknown) => fn, useRef: (v: unknown) => ({ current: v }),
      useState: (v: unknown) => { const k = i++; states[k] = v; return [states[k], (n: unknown) => { states[k] = typeof n === 'function' ? (n as (p: unknown) => unknown)(states[k]) : n; }]; },
      useEffect: () => {}, authHeaders: async () => ({}),
      apiFetch: async (_p: string, o: { method?: string; body?: string }) => {
        if (o.method === 'POST') { sent.push(JSON.parse(o.body ?? '{}').confirmedShortRaceIds); return ok; }
        gets += 1;
        if (gets === 1) { await slow; return { ok: true, status: 200, data: { ...base, shortRaces: [], cannotStartRaceIds: ['old'] } }; }
        return { ok: true, status: 200, data: { ...base, shortRaces: [], cannotStartRaceIds: [] } };
      },
      setTimeout: () => 0, clearTimeout: () => {},
    });
    const api = hook({ now });
    const first = api.reload();
    clockNow += 1000;
    await api.reload();
    release(null);
    assert.deepEqual(plain((await first)?.cannotStartRaceIds), [], 'the older answer is dropped; the caller gets the newer status');
    assert.deepEqual(plain(await api.press()), { ok: true });
    assert.deepEqual(plain(sent), [[]]);
  }
});

test('#8936 review: an older success landing after a newer failure does not bring the old list back', async () => {
  clockNow = 0;
  const sent: string[][] = [];
  let release: (v: unknown) => void = () => {};
  const slow = new Promise((r) => { release = r; });
  let gets = 0;
  const states: unknown[] = [];
  let i = 0;
  const hook = runInNewContext(`${source}
useTrainNow`, {
    ...state, AbortController, DOMException,
    useCallback: (fn: unknown) => fn, useRef: (v: unknown) => ({ current: v }),
    useState: (v: unknown) => { const k = i++; states[k] = v; return [states[k], (n: unknown) => { states[k] = typeof n === 'function' ? (n as (p: unknown) => unknown)(states[k]) : n; }]; },
    useEffect: () => {}, authHeaders: async () => ({}),
    apiFetch: async (_p: string, o: { method?: string; body?: string }) => {
      if (o.method === 'POST') { sent.push(JSON.parse(o.body ?? '{}').confirmedShortRaceIds); return short(['jun']); }
      gets += 1;
      if (gets === 1) { await slow; return { ok: true, status: 200, data: { ...base, shortRaces: [], cannotStartRaceIds: ['jun'] } }; }
      return { ok: false, status: 500, data: null };
    },
    setTimeout: () => 0, clearTimeout: () => {},
  });
  const api = hook({ now });
  const first = api.reload();
  assert.equal(await api.reload(), null);
  release(null);
  await first;
  assert.deepEqual(plain(await api.press()), { ok: false, error: 'short_races_confirm' });
  assert.deepEqual(plain(sent[0]), [], 'jun is asked about, not sent as answered');
});

test('#8936 review: a missing login clears the list', async () => {
  clockNow = 0;
  let authed = true;
  const sent: string[][] = [];
  const states: unknown[] = [];
  let i = 0;
  const hook = runInNewContext(`${source}
useTrainNow`, {
    ...state, AbortController, DOMException,
    useCallback: (fn: unknown) => fn, useRef: (v: unknown) => ({ current: v }),
    useState: (v: unknown) => { const k = i++; states[k] = v; return [states[k], (n: unknown) => { states[k] = typeof n === 'function' ? (n as (p: unknown) => unknown)(states[k]) : n; }]; },
    useEffect: () => {}, authHeaders: async () => (authed ? {} : null),
    apiFetch: async (_p: string, o: { method?: string; body?: string }) => {
      if (o.method === 'POST') { sent.push(JSON.parse(o.body ?? '{}').confirmedShortRaceIds); return ok; }
      return { ok: true, status: 200, data: { ...base, shortRaces: [], cannotStartRaceIds: ['jun'] } };
    },
    setTimeout: () => 0, clearTimeout: () => {},
  });
  const api = hook({ now });
  await api.reload();
  authed = false;
  assert.equal(await api.reload(), null);
  authed = true;
  await api.press();
  assert.deepEqual(plain(sent), [[]]);
});

test('#9704 the season cutover begins after the page was opened: the press shows the state, not an error', async () => {
  const opening = { enabled: true, available: false, reason: 'season_opening', openingSeason: 7, todayRaces: [], instant: false };
  const h = harness({
    statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: [] }, opening],
    presses: [{ ok: false, status: 409, data: { error: 'season_opening', openingSeason: 7 } }],
  });
  await h.api.reload();
  assert.deepEqual(plain(await h.api.press()), { ok: false, error: 'season_opening' });
  assert.deepEqual([h.status().reason, h.status().openingSeason], ['season_opening', 7]);
  assert.equal(h.error(), null);
});

test('#8936 Codex: a race the fresh check no longer calls unstartable is asked about, not carried into the retry', async () => {
  const h = harness({
    statuses: [{ ...base, shortRaces: [], cannotStartRaceIds: ['u23'] }, { ...base, shortRaces: [], cannotStartRaceIds: ['jun'] }],
    presses: [short(['u23', 'jun'])],
  });
  await h.api.reload();
  assert.deepEqual(plain(await h.api.press()), { ok: false, error: 'short_races_confirm' });
  assert.deepEqual(plain(h.sent), [['u23']], 'no retry: U23 gained a rider and the player must decide');
  assert.deepEqual(plain(h.status().shortRaces.map((r) => r.id)), ['u23']);
});
