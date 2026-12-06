// #9074 G · loftet, det huskede svar og motorlåsen for siderne bag tanstack_table_9074.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ENGINE_CACHE_KEY,
  FLAG_WAIT_CAP_MS,
  LEGACY_ENGINE_CACHE_KEY,
  decideEngine,
  engineAfterCap,
  readCachedEngine,
  writeCachedEngine,
} from "./tanstackTableEngine.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    data,
  };
}

test("loftet er målt i prod (p95 821 ms koldt) og højst 800 ms", () => {
  assert.ok(FLAG_WAIT_CAP_MS > 0 && FLAG_WAIT_CAP_MS <= 800);
});

test("det huskede svar: tændt, slukket eller intet; ulæseligt lager = intet", () => {
  assert.equal(readCachedEngine(memoryStorage()), null);
  assert.equal(readCachedEngine(memoryStorage({ [ENGINE_CACHE_KEY]: "1" })), true);
  assert.equal(readCachedEngine(memoryStorage({ [ENGINE_CACHE_KEY]: "0" })), false);
  assert.equal(readCachedEngine(memoryStorage({ [ENGINE_CACHE_KEY]: "ja" })), null);
  assert.equal(readCachedEngine(null), null);
  const broken = { getItem: () => { throw new Error("blokeret"); }, setItem: () => { throw new Error("fuldt"); } };
  assert.equal(readCachedEngine(broken), null);
  assert.doesNotThrow(() => writeCachedEngine(broken, true));
  const store = memoryStorage();
  writeCachedEngine(store, true);
  assert.equal(readCachedEngine(store), true);
  writeCachedEngine(store, false);
  assert.equal(readCachedEngine(store), false);
});

test("den gamle nøgle fra #9226 ryddes, når det nye svar skrives, og læses aldrig", () => {
  const store = memoryStorage({ [LEGACY_ENGINE_CACHE_KEY]: "0" });
  assert.equal(readCachedEngine(store), null);
  writeCachedEngine(store, true);
  assert.equal(store.data.has(LEGACY_ENGINE_CACHE_KEY), false);
  assert.equal(readCachedEngine(store), true);
  const noRemove = { getItem: () => null, setItem: () => {}, removeItem: () => { throw new Error("blokeret"); } };
  assert.doesNotThrow(() => writeCachedEngine(noRemove, false));
});

test("loftet uden svar giver den nuværende tabel; en valgt motor står", () => {
  assert.equal(engineAfterCap(null), false);
  assert.equal(engineAfterCap(true), true);
  assert.equal(engineAfterCap(false), false);
});

test("før rytterne er tegnet, følger motoren det nyeste svar; bagefter er den låst", () => {
  assert.equal(decideEngine(null, true, false), true);
  assert.equal(decideEngine(false, true, false), true); // svaret kom, mens tabellen stadig indlæste
  assert.equal(decideEngine(false, true, true), false); // rytterne står der: intet hop
  assert.equal(decideEngine(true, false, true), true);
});

// Samme forløb som RidersPage: loft-timer + flag-svar + rytter-svar, med falske timere.
function simulate({ flagAfterMs, flagOn, ridersAfterMs }: { flagAfterMs: number; flagOn: boolean; ridersAfterMs: number }) {
  let engine: boolean | null = null;
  let rowsShown = false;
  const engines: Array<{ ms: number; engine: boolean | null; rowsShown: boolean }> = [];
  const events = [
    { ms: FLAG_WAIT_CAP_MS, run: () => { engine = engineAfterCap(engine); } },
    { ms: flagAfterMs, run: () => { engine = decideEngine(engine, flagOn, rowsShown); } },
    { ms: ridersAfterMs, run: () => {} },
  ].sort((a, b) => a.ms - b.ms);
  for (const event of events) {
    event.run();
    if (!rowsShown && engine !== null && event.ms >= ridersAfterMs) rowsShown = true;
    engines.push({ ms: event.ms, engine, rowsShown });
  }
  return { engine, firstRowsAt: engines.find((e) => e.rowsShown)?.ms ?? null, engines };
}

test("loftet: et langsomt flagsvar (2 s) holder ikke rytterne tilbage ud over loftet, og motoren skifter ikke bagefter", () => {
  const slow = simulate({ flagAfterMs: 2000, flagOn: true, ridersAfterMs: 300 });
  assert.equal(slow.firstRowsAt, FLAG_WAIT_CAP_MS);
  assert.equal(slow.engine, false); // tegnet med den nuværende tabel, og den bliver
});

test("loftet: et hurtigt svar vælger motoren, før rytterne tegnes", () => {
  const fast = simulate({ flagAfterMs: 450, flagOn: true, ridersAfterMs: 600 });
  assert.equal(fast.firstRowsAt, 600);
  assert.equal(fast.engine, true);
});

test("loftet: rytter-svaret er langsommere end flagsvaret, så venter siden ikke ekstra", () => {
  const slowRiders = simulate({ flagAfterMs: 500, flagOn: false, ridersAfterMs: 1200 });
  assert.equal(slowRiders.firstRowsAt, 1200);
  assert.equal(slowRiders.engine, false);
});
