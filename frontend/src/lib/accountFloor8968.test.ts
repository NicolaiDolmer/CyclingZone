import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

const { applyAccountFloor, setAccountFloor, clearAccountFloor, ACCOUNT_FLOOR_KEY } = await import("./accountFloor8968.ts");
const { readLastSeenRoadmap, isRoadmapUnread, isRoadmapItemNew, LAST_SEEN_KEY: RM_KEY } = await import("./roadmapUnread.ts");
const { readLastSeenPatchNotes, isPatchNotesUnread, LAST_SEEN_KEY: PN_KEY } = await import("./patchNotesUnread.js");

const CREATED = "2026-12-03T09:30:00.000Z";
beforeEach(() => store.clear());

test("ny konto: roadmap-punkter fra før oprettelsen er ikke ulæst", () => {
  setAccountFloor(CREATED);
  const lastSeen = readLastSeenRoadmap();
  assert.equal(lastSeen, CREATED);
  assert.equal(isRoadmapUnread("2026-11-20T10:00:00Z", lastSeen), false);
  assert.equal(isRoadmapItemNew("2026-11-20T10:00:00Z", lastSeen), false);
});

test("ny konto: roadmap-punkt oprettet efter kontoen er ulæst", () => {
  setAccountFloor(CREATED);
  assert.equal(isRoadmapUnread("2026-12-03T11:00:00Z", readLastSeenRoadmap()), true);
});

test("ny konto: patch notes fra før oprettelsen er ikke ulæst, en senere dag er", () => {
  setAccountFloor(CREATED);
  const lastSeen = readLastSeenPatchNotes();
  assert.equal(lastSeen, "2026-12-03");
  assert.equal(isPatchNotesUnread("2026-12-02", lastSeen), false);
  assert.equal(isPatchNotesUnread("2026-12-03", lastSeen), false);
  assert.equal(isPatchNotesUnread("2026-12-04", lastSeen), true);
});

test("eksisterende konto: en nyere lokal markør vinder, adfærden er uændret", () => {
  setAccountFloor("2026-05-01T00:00:00Z");
  store.set(RM_KEY, "2026-11-30T12:00:00Z");
  store.set(PN_KEY, "2026-11-30");
  assert.equal(readLastSeenRoadmap(), "2026-11-30T12:00:00Z");
  assert.equal(isRoadmapUnread("2026-12-01T00:00:00Z", readLastSeenRoadmap()), true);
  assert.equal(readLastSeenPatchNotes(), "2026-11-30");
  assert.equal(isPatchNotesUnread("2026-12-01", readLastSeenPatchNotes()), true);
  assert.equal(isPatchNotesUnread("2026-11-30", readLastSeenPatchNotes()), false);
});

test("uden gulv (udlogget/ukendt): som før — tom markør tæller som ulæst", () => {
  assert.equal(readLastSeenRoadmap(), null);
  assert.equal(isRoadmapUnread("2026-11-20T10:00:00Z", readLastSeenRoadmap()), true);
  assert.equal(isPatchNotesUnread("2026-11-20", readLastSeenPatchNotes()), true);
});

test("udlogning rydder gulvet; ugyldig oprettelsestid ignoreres", () => {
  setAccountFloor(CREATED);
  assert.equal(store.get(ACCOUNT_FLOOR_KEY), CREATED);
  clearAccountFloor();
  assert.equal(store.has(ACCOUNT_FLOOR_KEY), false);
  setAccountFloor("ikke en dato");
  assert.equal(store.has(ACCOUNT_FLOOR_KEY), false);
  assert.equal(applyAccountFloor("roadmap", null, undefined), null);
});
