import test from "node:test";
import assert from "node:assert/strict";
import { readSeasonChangeHint, SEASON_CHANGE_HINT_KEY, writeSeasonChangeHint } from "./seasonChangeHint.ts";

const status = { started: false, changeAt: "2026-12-26T16:00:00.000Z", fromSeason: 6, toSeason: 7 };
const before = Date.parse("2026-12-24T10:00:00Z");
function store(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test("det seneste skifte huskes for den spiller, der så det, og kun til det begynder", () => {
  const device = store();
  writeSeasonChangeHint("a", status, device);
  assert.deepEqual(readSeasonChangeHint("a", before, device), status);
  assert.equal(readSeasonChangeHint("b", before, device), null, "en anden spiller på samme enhed");
  assert.equal(readSeasonChangeHint(null, before, device), null, "ikke logget ind");
  assert.equal(readSeasonChangeHint("a", Date.parse(status.changeAt), device), null, "skiftet er begyndt");
});

test("er der intet skifte længere, eller er kontakten slukket, glemmes det", () => {
  const device = store();
  writeSeasonChangeHint("a", status, device);
  writeSeasonChangeHint("a", null, device);
  assert.equal(readSeasonChangeHint("a", before, device), null);
});

test("et ødelagt eller blokeret lager er som en enhed, der intet husker", () => {
  assert.equal(readSeasonChangeHint("a", before, store({ [SEASON_CHANGE_HINT_KEY]: "{" })), null);
  assert.equal(readSeasonChangeHint("a", before, store({ [SEASON_CHANGE_HINT_KEY]: "{\"viewerId\":\"a\"}" })), null);
  const blocked = { getItem: () => { throw new Error("blokeret"); }, setItem: () => { throw new Error("blokeret"); }, removeItem: () => { throw new Error("blokeret"); } };
  assert.equal(readSeasonChangeHint("a", before, blocked), null);
  assert.doesNotThrow(() => writeSeasonChangeHint("a", status, blocked));
});
