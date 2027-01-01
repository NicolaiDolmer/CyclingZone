import assert from "node:assert/strict";
import test from "node:test";
import { hasAccountOnDevice, rememberAccountOnDevice } from "./knownDevice.ts";

test("remembers that a player has used this device, and survives blocked storage", () => {
  const map = new Map<string, string>();
  const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
  assert.equal(hasAccountOnDevice(storage), false);
  rememberAccountOnDevice(storage);
  assert.equal(hasAccountOnDevice(storage), true);
  const blocked = { getItem(): string { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(hasAccountOnDevice(blocked), false);
  assert.doesNotThrow(() => rememberAccountOnDevice(blocked));
  assert.equal(hasAccountOnDevice(null), false);
});
