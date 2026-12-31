import assert from "node:assert/strict";
import { mock, test } from "node:test";
import vm from "node:vm";

import { attemptRecoveryReload, installChunkReloadHandlers, RECOVERY_BUDGET_KEY } from "./chunkErrors.js";
import { createPageGoneCheck, isFromAnotherPage } from "./pageOwner.ts";
import { createReleaseReloader } from "./releaseWatch.js";

// Fast ur for hele filen: både udgivelsesvagten og budgettet for genindlæsninger læser Date.now().
mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 29, 12) });

// JS-filens typer udledes af standardværdierne og kender derfor ikke alle felter.
const createReloader = createReleaseReloader as unknown as (
  options: Record<string, unknown>,
) => { runCheck: (trigger: string) => Promise<void> };

// Node har ét vindue. Et vm-miljø har sine egne indbyggede klasser ligesom en anden side.
const foreignEvent = (payload?: unknown) =>
  Object.assign(vm.runInNewContext("new (class Event {})()") as object, { payload });
const ownEvent = (payload?: unknown) => Object.assign(new Event("vite:preloadError"), { payload });
const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

function setup() {
  const listeners = new Map<string, (event: unknown) => void>();
  const timers: Array<() => void> = [];
  const storage = memoryStorage();
  const state = { reloads: 0 };
  installChunkReloadHandlers({
    target: {
      addEventListener: (type: string, fn: unknown) => { listeners.set(type, fn as (event: unknown) => void); },
      removeEventListener: () => {},
    },
    release: "r1",
    storage,
    reload: () => { state.reloads += 1; },
    schedule: (fn) => { timers.push(fn); },
    fetchFn: async () => ({ ok: true }),
    url: "https://cyclingzone.org/",
  });
  return {
    state, storage,
    send: (event: unknown) => listeners.get("vite:preloadError")?.(event),
    settle: async () => { for (const fn of timers.splice(0)) fn(); await flush(); },
  };
}

test("kun en hændelse fra en anden sides kode bliver genkendt; tvivl er nej", () => {
  assert.equal(isFromAnotherPage(foreignEvent()), true);
  class OwnSubclass extends Event {}
  for (const event of [ownEvent(), new OwnSubclass("x"), {}, Object.create(null), null, undefined, { constructor: null }, { constructor: {} }]) {
    assert.equal(isFromAnotherPage(event), false);
  }
  const broken = Object.defineProperty({}, "constructor", { get() { throw new Error("må ikke læses"); } });
  assert.equal(isFromAnotherPage(broken), false);
});

for (const [name, target, key] of [
  ["window.Function", globalThis, "Function"],
  ["Function.prototype.constructor", Function.prototype, "constructor"],
] as const) {
  test(`sidens egen fejl er aldrig fremmed, selv om en udvidelse har erstattet ${name}`, () => {
    const original = Object.getOwnPropertyDescriptor(target, key)!;
    const replacement = function Function() {};
    replacement.constructor = replacement;
    Object.defineProperty(target, key, { ...original, value: replacement });
    try {
      assert.equal(isFromAnotherPage(ownEvent()), false);
    } finally {
      Object.defineProperty(target, key, original);
    }
  });
}

test("en fejl fra en anden side genindlæser ikke og bruger intet af budgettet", async () => {
  const page = setup();
  page.send(foreignEvent(new TypeError("Importing a module script failed.")));
  await page.settle();
  assert.equal(page.state.reloads, 0);
  assert.equal(page.storage.map.size, 0);
});

for (const [name, order] of [
  ["den anden sides fejl først", [foreignEvent, ownEvent]],
  ["sidens egen fejl først", [ownEvent, foreignEvent]],
] as const) {
  test(`sidens egen fejl genindlæser præcis én gang: ${name}`, async () => {
    const page = setup();
    const error = new TypeError("Importing a module script failed.");
    for (const make of order) page.send(make(error));
    await page.settle();
    await page.settle();
    assert.equal(page.state.reloads, 1);
  });
}

test("vinduet hører til en anden side, når dokumentet er skiftet, og igen til os efter tilbage", () => {
  const own = {};
  const win: { document?: unknown } = { document: own };
  const gone = createPageGoneCheck(win);
  assert.equal(gone(), false);
  win.document = {};
  assert.equal(gone(), true);
  win.document = own;
  assert.equal(gone(), false);
  Object.defineProperty(win, "document", { get() { throw new Error("anden adresse"); } });
  assert.equal(gone(), true);
  assert.equal(createPageGoneCheck(undefined)(), false);
});

for (const when of ["før", "under"] as const) {
  test(`en forladt side bruger ikke af budgettet og genindlæser ikke (forladt ${when} nettjekket)`, async () => {
    let gone = when === "før";
    let probes = 0;
    let claims = 0;
    let reloads = 0;
    const outcome = await attemptRecoveryReload({
      probe: async () => { probes += 1; gone = true; return true; },
      claim: () => { claims += 1; return true; },
      reload: () => { reloads += 1; },
      isAllowed: () => true,
      pageGone: () => gone,
    });
    assert.deepEqual([outcome, claims, reloads], ["cancelled", 0, 0]);
    // En side, der allerede er forladt, spørger heller ikke nettet.
    assert.equal(probes, when === "før" ? 0 : 1);
  });
}

test("udgivelsesvagten på en forladt side genindlæser ikke den nye side", async () => {
  for (const goneAfterProbe of [true, false]) {
    let gone = false;
    let reloads = 0;
    const storage = memoryStorage();
    const reloader = createReloader({
      win: {}, doc: { visibilityState: "visible" }, storage,
      watcher: { check: async () => ({ status: "ok", isNew: true, release: "b", frontendId: "b" }) },
      currentRelease: "a", currentFrontendId: "a",
      isAllowed: () => true, subscribeAllowed: () => () => {}, blockReasons: () => [],
      canReload: async () => { gone = goneAfterProbe; return true; },
      reload: () => { reloads += 1; },
      pageGone: () => gone,
    });
    await reloader.runCheck("test");
    assert.equal(reloads, goneAfterProbe ? 0 : 1);
    assert.equal(storage.map.has(RECOVERY_BUDGET_KEY), !goneAfterProbe);
    if (goneAfterProbe) assert.equal(storage.map.size, 0);
  }
});
