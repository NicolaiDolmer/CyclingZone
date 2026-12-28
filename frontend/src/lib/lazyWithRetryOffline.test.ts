// Nettet er vaek et oejeblik (CYCLINGZONE-56): siden skal vente og proeve igen,
// foer fejlen vises. Al tid her er kunstig: ingen proeve laeser det rigtige ur.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWithRetry } from "./lazyWithRetry.js";

const PAGE_URL = "https://cz.test/dashboard";
const CHUNK_URL = "https://cz.test/assets/DashboardPage-a1.js";
const ENTRY_URL = "https://cz.test/assets/index-b.js";
const MODULE = { default: "Dashboard" };
const chromiumError = () => new TypeError(`Failed to fetch dynamically imported module: ${CHUNK_URL}`);
// WebKit naevner ikke filen.
const webkitError = () => new TypeError("Importing a module script failed.");

const settle = async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); };

type World = { online?: boolean; status?: (url: string) => number; error?: () => Error; hang?: boolean };
type Result = { state: "venter" | "aaben" | "fejl"; value?: unknown; err?: Error; at?: number };

function world({ online = false, status = () => 200, error = chromiumError, hang = false }: World = {}) {
  const state = {
    now: 0, online, id: 0, imports: [] as number[],
    timers: new Map<number, { at: number; fn: () => void }>(),
    probes: [] as [number, string][], purges: [] as [number, string][],
    onOnline: new Set<() => void>(),
  };
  const options = {
    doc: { querySelectorAll: () => [{ src: ENTRY_URL }] },
    url: PAGE_URL,
    setTimer: (fn: () => void, ms: number) => { state.timers.set(state.id += 1, { at: state.now + ms, fn }); return state.id; },
    clearTimer: (id: number) => state.timers.delete(id),
    target: {
      addEventListener: (type: string, fn: () => void) => { assert.equal(type, "online"); state.onOnline.add(fn); },
      removeEventListener: (_type: string, fn: () => void) => state.onOnline.delete(fn),
    },
    fetchFn: async (url: string, init: RequestInit) => {
      (init.cache === "reload" ? state.purges : state.probes).push([state.now, url]);
      if (!state.online) { if (hang) await new Promise(() => {}); throw new TypeError("Load failed"); }
      const code = status(url);
      return { ok: code < 400, status: code };
    },
  };
  const importFn = async () => {
    state.imports.push(state.now);
    if (!state.online || status(CHUNK_URL) >= 400) throw error();
    return MODULE;
  };
  const advance = async (ms: number) => {
    const end = state.now + ms;
    for (;;) {
      await settle();
      const next = [...state.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      state.timers.delete(next[0]);
      state.now = next[1].at;
      next[1].fn();
    }
    state.now = end;
  };
  const run = () => {
    const result: Result = { state: "venter" };
    loadWithRetry(importFn, options).then(
      (value: unknown) => Object.assign(result, { state: "aaben", value, at: state.now }),
      (err: Error) => Object.assign(result, { state: "fejl", err, at: state.now }),
    );
    return result;
  };
  return { state, advance, run };
}

for (const [name, error] of [["Chromium", chromiumError], ["WebKit", webkitError]] as const) {
  test(`${name}: nettet er vaek i 4 sekunder, og siden aabner uden fejl`, async () => {
    const w = world({ error });
    const result = w.run();
    await w.advance(4000);
    assert.equal(result.state, "venter", "ingen fejl, mens nettet mangler");
    w.state.online = true;
    await w.advance(2000);
    assert.equal(result.state, "aaben");
    assert.equal(result.value, MODULE);
    assert.equal(w.state.timers.size, 0, "ingen timer bliver haengende");
    assert.equal(w.state.onOnline.size, 0, "ingen lytter bliver haengende");
  });

  test(`${name}: nettet kommer aldrig tilbage, saa kommer fejlen efter ca. 8 sekunder`, async () => {
    const w = world({ error });
    const result = w.run();
    await w.advance(7900);
    assert.equal(result.state, "venter");
    await w.advance(200);
    assert.equal(result.state, "fejl");
    assert.equal(result.err?.name, "ChunkLoadError");
    assert.match(result.err?.message ?? "", /chunk reload needed/);
    assert.ok(w.state.probes.length <= 8, "faa forsoeg, ikke en stroem af kald");
    assert.equal(w.state.timers.size, 0);
    assert.equal(w.state.onOnline.size, 0);
  });

  test(`${name}: filen mangler efter en ny udgave, og fejlen kommer straks`, async () => {
    const w = world({ error, online: true, status: (url) => (url === CHUNK_URL ? 404 : 200) });
    const result = w.run();
    await w.advance(0);
    assert.equal(result.state, "fejl");
    assert.equal(result.err?.name, "ChunkLoadError");
    assert.equal(result.at, 0, "ingen ventetid");
    assert.equal(w.state.imports.length, 2, "ikke flere forsoeg end foer");
    assert.equal(w.state.probes.length, 0, "ingen ekstra kald");
  });
}

test("browseren siger online: der proeves med det samme", async () => {
  const w = world();
  const result = w.run();
  await w.advance(3700);
  w.state.online = true;
  for (const fn of [...w.state.onOnline]) fn();
  await w.advance(0);
  assert.equal(result.state, "aaben");
  assert.equal(result.at, 3700);
});

test("en falsk online-melding stopper ikke ventetiden", async () => {
  const w = world();
  const result = w.run();
  for (let i = 0; i < 12; i += 1) {
    await w.advance(100);
    for (const fn of [...w.state.onOnline]) fn();
  }
  await w.advance(3000);
  assert.equal(result.state, "venter");
  w.state.online = true;
  await w.advance(3000);
  assert.equal(result.state, "aaben");
});

test("kald, der aldrig svarer, holder ikke siden fast", async () => {
  const w = world({ hang: true });
  const result = w.run();
  await w.advance(8100);
  assert.equal(result.state, "fejl", "cache-rensningen taeller med i de ca. 8 sekunder");
});

test("filen er vaek, da nettet kommer tilbage: cachen renses, og fejlen gaar videre", async () => {
  const w = world({ status: (url) => (url === CHUNK_URL ? 404 : 200) });
  const result = w.run();
  await w.advance(1000);
  w.state.online = true;
  await w.advance(2000);
  assert.equal(result.state, "fejl");
  assert.equal(result.err?.name, "ChunkLoadError");
  assert.equal(w.state.purges.at(-1)?.[1], CHUNK_URL, "cachen renses, mens nettet virker, saa genindlaesningen hjaelper");
  assert.ok((w.state.purges.at(-1)?.[0] ?? 0) >= 1000);
});

test("nettet ryger igen, foer filen er hentet: der ventes videre paa samme ur", async () => {
  let drops = 1;
  const w = world({ status: () => { if (drops > 0) { drops -= 1; w.state.online = false; } return 200; } });
  const result = w.run();
  await w.advance(1000);
  w.state.online = true;
  await w.advance(3000);
  assert.equal(drops, 0, "nettet var tilbage et oejeblik");
  assert.equal(result.state, "venter", "ingen fejl, saa laenge der er ventetid tilbage");
  w.state.online = true;
  await w.advance(2000);
  assert.equal(result.state, "aaben");
  assert.equal(w.state.timers.size, 0);
  assert.equal(w.state.onOnline.size, 0);
});

test("ustabilt net hele tiden: fejlen kommer stadig efter ca. 8 sekunder", async () => {
  const w = world({ status: () => { w.state.online = false; return 200; } });
  const result = w.run();
  await w.advance(0);
  for (let i = 0; i < 79; i += 1) { w.state.online = true; await w.advance(100); }
  assert.equal(result.state, "venter");
  await w.advance(200);
  assert.equal(result.state, "fejl");
  assert.ok(w.state.imports.length <= 9, "pauserne bliver ved med at stige");
});
