import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_MENU_HEADER, readMenuHeader, writeMenuHeader } from "./menuHeaderShape.ts";

function withStorage(run: (store: Map<string, string>) => void) {
  const store = new Map<string, string>();
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value),
  } });
  try { run(store); } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before); else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

test("formen huskes pr. spiller, og nye svar lægges oven i de kendte", () => withStorage(() => {
  writeMenuHeader("a", { mode: "available", digits: 8 });
  writeMenuHeader("a", { division: false, pro: "founder" });
  assert.deepEqual(readMenuHeader("a"), { mode: "available", digits: 8, division: false, sales: false, pro: "founder" });
  assert.deepEqual(readMenuHeader("b"), DEFAULT_MENU_HEADER);
}));

test("ødelagt eller fremmed indhold giver standardformen", () => withStorage((store) => {
  for (const value of ["{", "null", "7", '{"mode":"x","pro":5,"sales":"ja","digits":"8"}']) {
    store.set("cz-menu-header:a", value);
    assert.deepEqual(readMenuHeader("a"), DEFAULT_MENU_HEADER);
  }
}));

test("uden spiller eller lager bruges standardformen", () => {
  assert.deepEqual(readMenuHeader(undefined), DEFAULT_MENU_HEADER);
  assert.doesNotThrow(() => writeMenuHeader("a", { sales: true }));
});
