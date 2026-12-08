// #9181 · Dashboardets huskede svar om dagens etaper og manglende udtagelse.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DASHBOARD_RESERVE_KEY,
  clearDashboardReserveHints,
  readTodayStagesHint, writeTodayStagesHint,
  readSquadCtaHint, writeSquadCtaHint,
  readSquadCtaCountdownHint, forgetSquadCtaHint,
} from "./dashboardReserveHints.ts";

function memory() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    raw: () => map.get(DASHBOARD_RESERVE_KEY),
  };
}

test("intet husket er ukendt, så siden opfører sig som før", () => {
  const store = memory();
  assert.equal(readTodayStagesHint("team-a", "2026-12-05", store), null);
  assert.equal(readSquadCtaHint("team-a", store), null);
  assert.equal(readTodayStagesHint(null, "2026-12-05", store), null);
});

test("dagens etaper gælder kun for samme hold og samme København-dag", () => {
  const store = memory();
  writeTodayStagesHint("team-a", "2026-12-05", false, store);
  assert.equal(readTodayStagesHint("team-a", "2026-12-05", store), false);
  assert.equal(readTodayStagesHint("team-a", "2026-12-06", store), null);
  assert.equal(readTodayStagesHint("team-b", "2026-12-05", store), null);
  writeTodayStagesHint("team-a", "2026-12-06", true, store);
  assert.equal(readTodayStagesHint("team-a", "2026-12-06", store), true);
});

test("manglende udtagelse huskes pr. hold og glemmes efter et gem", () => {
  const store = memory();
  writeSquadCtaHint("team-a", true, store);
  writeTodayStagesHint("team-a", "2026-12-05", true, store);
  assert.equal(readSquadCtaHint("team-a", store), true);
  assert.equal(readSquadCtaHint("team-b", store), null);
  forgetSquadCtaHint(store);
  assert.equal(readSquadCtaHint("team-a", store), false);
  // De to svar deler nøgle, men overskriver ikke hinanden.
  assert.equal(readTodayStagesHint("team-a", "2026-12-05", store), true);
});

test("et andet hold på samme enhed erstatter det huskede", () => {
  const store = memory();
  writeSquadCtaHint("team-a", true, store);
  writeSquadCtaHint("team-b", false, store);
  assert.equal(readSquadCtaHint("team-a", store), null);
  assert.equal(readSquadCtaHint("team-b", store), false);
});

test("blokeret eller ødelagt lager kaster aldrig", () => {
  const broken = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("QuotaExceeded"); } };
  assert.equal(readSquadCtaHint("team-a", broken), null);
  assert.doesNotThrow(() => writeSquadCtaHint("team-a", true, broken));
  assert.doesNotThrow(() => forgetSquadCtaHint(broken));
  const junk = { getItem: () => "{ikke json", setItem: () => {} };
  assert.equal(readTodayStagesHint("team-a", "2026-12-05", junk), null);
  assert.equal(readSquadCtaHint(null, null), null);
});

test("logud rydder enhedens huskede svar", () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
  writeSquadCtaHint("team-a", true, store);
  clearDashboardReserveHints(store);
  assert.equal(readSquadCtaHint("team-a", store), null);
  assert.doesNotThrow(() => clearDashboardReserveHints({ removeItem: () => { throw new Error("SecurityError"); } }));
});

test("kortets nedtælling huskes sammen med udtagelsen, så pladsholderen ligner kortet", () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
  assert.equal(readSquadCtaCountdownHint("team-a", store), null);
  writeSquadCtaHint("team-a", true, store, false);
  assert.equal(readSquadCtaHint("team-a", store), true);
  assert.equal(readSquadCtaCountdownHint("team-a", store), false);
  writeSquadCtaHint("team-a", true, store, true);
  assert.equal(readSquadCtaCountdownHint("team-a", store), true);
  // Uden nedtællings-svar røres den huskede værdi ikke.
  writeSquadCtaHint("team-a", false, store);
  assert.equal(readSquadCtaCountdownHint("team-a", store), true);
  assert.equal(readSquadCtaCountdownHint("team-b", store), null);
});
