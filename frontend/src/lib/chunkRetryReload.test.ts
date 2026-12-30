// En fejlet kodefil, der lykkes i nyt forsøg, må ikke genindlæse siden.
// Prøverne går gennem den rigtige loadWithRetry og den rigtige handler: importen
// melder sin fejl på `vite:preloadError`, præcis som Vites hjælper gør.
import test, { mock } from "node:test";
import assert from "node:assert/strict";

import {
  CHUNK_RETRY_WAIT_MS,
  RECOVERY_BUDGET_KEY,
  __resetRecoveryDeferredForTests,
  getChunkReloadKey,
  importWithoutReload,
  installChunkReloadHandlers,
  onRecoveryDeferred,
} from "./chunkErrors.js";
import { lazyWithRetry, loadOptionalWithRetry, loadWithRetry } from "./lazyWithRetry.js";
import { __resetReloadGateForTests, acquireReloadBlock, RELOAD_BLOCK_REASONS } from "./reloadGate.js";

// Fast ur for hele filen: budgettet og låsen mod genindlæsning læser Date.now().
mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 29, 12) });

const RELEASE = "rel-retry";
const RETRY_CAP = CHUNK_RETRY_WAIT_MS;

type Listener = (event: object) => void;
type FakeStorage = { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void; removeItem: (key: string) => void };
type Probe = (count: number) => Promise<unknown>;

function setup({ probe = async () => ({ ok: true }), storage: previous }: { probe?: Probe; storage?: FakeStorage } = {}) {
  const listeners = new Map<string, Listener[]>();
  const target = {
    addEventListener: (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    removeEventListener: (type: string, fn: Listener) => listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== fn)),
    dispatch: (type: string, event: object = {}) => (listeners.get(type) ?? []).forEach((fn) => fn(event)),
  };
  const values = new Map<string, string>();
  const storage: FakeStorage = previous ?? {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)); },
    removeItem: (key: string) => { values.delete(key); },
  };
  let now = 0;
  let queue: Array<{ fn: () => void; at: number }> = [];
  const settle = async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); };
  const advance = async (ms: number) => {
    const end = now + ms;
    await settle();
    for (;;) {
      const next = queue.filter((entry) => entry.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      queue = queue.filter((entry) => entry !== next);
      now = next.at;
      next.fn();
      await settle();
    }
    now = end;
  };
  const state = { reloads: 0, probes: 0, storage };
  installChunkReloadHandlers({
    target,
    storage,
    release: RELEASE,
    reload: () => { state.reloads += 1; },
    schedule: (fn: () => void, ms: number) => { queue.push({ fn, at: now + ms }); },
    fetchFn: () => { state.probes += 1; return probe(state.probes); },
    url: "https://cyclingzone.org/planning",
  });
  // Som Vites hjælper: først eventet med fejlen, så afvisningen af selve importen.
  const fail = (file: string): never => {
    const error = new TypeError(`Failed to fetch dynamically imported module: https://cyclingzone.org/assets/${file}`);
    target.dispatch("vite:preloadError", { payload: error });
    throw error;
  };
  const untouched = () => {
    assert.equal(storage.getItem(getChunkReloadKey(RELEASE)), null, "nøglen for udgaven er ikke brugt");
    assert.equal(storage.getItem(RECOVERY_BUDGET_KEY), null, "intet forsøg i timen er brugt");
  };
  return { target, state, advance, fail, untouched };
}

const deferred = () => {
  let resolve!: (value?: unknown) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const MODULE = { default: () => null };
// Serveren svarer (404), så loadWithRetry venter ikke på nettet.
const ANSWERS = { fetchFn: async () => ({ ok: false, status: 404 }) };

test("lykkes nyt forsøg, genindlæses siden ikke, og intet forsøg er brugt", async () => {
  const { state, advance, fail, untouched } = setup();
  let calls = 0;
  const loaded = await loadWithRetry(async () => (++calls === 1 ? fail("TrafficBeacon-a.js") : MODULE), ANSWERS);
  assert.equal(loaded, MODULE);
  await advance(RETRY_CAP * 2);
  assert.equal(state.reloads, 0);
  assert.equal(state.probes, 0, "siden spørger ikke engang efter sig selv");
  untouched();
});

test("en afbestilt genindlæsning tager ikke redningen fra en senere ægte fejl", async () => {
  const { state, advance, fail } = setup();
  let calls = 0;
  await loadWithRetry(async () => (++calls === 1 ? fail("A-1.js") : MODULE), ANSWERS);
  await advance(1000);
  assert.equal(state.reloads, 0);
  await assert.rejects(loadWithRetry(async () => fail("B-old.js"), ANSWERS));
  await advance(250);
  assert.equal(state.reloads, 1);
});

test("to filer fejler: den ene lykkes, men den anden får stadig sin genindlæsning", async () => {
  for (const order of ["lykkes først", "fejler først"]) {
    const { state, advance, fail } = setup();
    let calls = 0;
    const good = () => loadWithRetry(async () => (++calls === 1 ? fail("Good-1.js") : MODULE), ANSWERS);
    const bad = () => assert.rejects(loadWithRetry(async () => fail("Gone-1.js"), ANSWERS));
    await Promise.all(order === "lykkes først" ? [good(), bad()] : [bad(), good()]);
    await advance(250);
    assert.equal(state.reloads, 1, order);
    await advance(RETRY_CAP * 2);
    assert.equal(state.reloads, 1, `${order}: aldrig mere end én`);
  }
});

test("et langsomt nyt forsøg ventes ud, og lykkes det, sker der intet", async () => {
  const { state, advance, fail, untouched } = setup();
  const second = deferred();
  let calls = 0;
  const loading = loadWithRetry(async () => (++calls === 1 ? fail("Slow-1.js") : second.promise), ANSWERS);
  await advance(4000);
  assert.equal(state.reloads, 0, "der ventes på svaret");
  second.resolve(MODULE);
  assert.equal(await loading, MODULE);
  await advance(RETRY_CAP * 2);
  assert.equal(state.reloads, 0);
  untouched();
});

test("et langsomt nyt forsøg, der fejler, genindlæser med det samme bagefter", async () => {
  const { state, advance, fail } = setup();
  const second = deferred();
  let calls = 0;
  const loading = loadWithRetry(async () => {
    if (++calls === 1) return fail("Slow-2.js");
    await second.promise;
    return fail("Slow-2.js");
  }, ANSWERS);
  await advance(4000);
  assert.equal(state.reloads, 0);
  second.resolve();
  await assert.rejects(loading);
  await advance(250);
  assert.equal(state.reloads, 1);
});

test("tager rensningen af cachen over 250 ms, genindlæses siden, så snart den er færdig", async () => {
  const { state, advance, fail } = setup();
  const purge = deferred();
  const loading = assert.rejects(loadWithRetry(async () => fail("Gone-slow.js"), { fetchFn: () => purge.promise }));
  await advance(1000);
  assert.equal(state.reloads, 0, "forsøget er ikke afgjort endnu");
  purge.resolve({ ok: false, status: 404 });
  await loading;
  await advance(0);
  assert.equal(state.reloads, 1, "ikke først efter loftet");
});

test("et nyt forsøg, der aldrig svarer, blokerer ikke redningen for evigt", async () => {
  const { state, advance, fail } = setup();
  let calls = 0;
  void loadWithRetry(async () => (++calls === 1 ? fail("Hang-1.js") : new Promise(() => {})), ANSWERS);
  await advance(250 + RETRY_CAP - 1);
  assert.equal(state.reloads, 0);
  await advance(1);
  assert.equal(state.reloads, 1);
});

test("mens en fil venter på sit nye forsøg, reddes en anden fil lige så hurtigt som i dag", async () => {
  const { state, advance, fail } = setup();
  let calls = 0;
  void loadWithRetry(async () => (++calls === 1 ? fail("Hang-2.js") : new Promise(() => {})), ANSWERS);
  await advance(1000);
  assert.throws(() => fail("direct-import.js"));
  await advance(249);
  assert.equal(state.reloads, 0);
  await advance(1);
  assert.equal(state.reloads, 1);
});

test("gammel fil efter et deploy: genindlæses efter 250 ms som i dag, præcis én gang", async () => {
  const { state, advance, fail } = setup();
  await assert.rejects(loadWithRetry(async () => fail("TeamPage-old.js"), ANSWERS));
  await advance(249);
  assert.equal(state.reloads, 0);
  await advance(1);
  assert.equal(state.reloads, 1);
  await assert.rejects(loadWithRetry(async () => fail("TeamPage-old.js"), ANSWERS));
  await advance(RETRY_CAP * 2);
  assert.equal(state.reloads, 1, "aldrig i ring");
});

test("fejl uden om loadWithRetry virker som i dag", async () => {
  const cases: Record<string, (kit: ReturnType<typeof setup>) => void> = {
    "import uden nyt forsøg": ({ fail }) => assert.throws(() => fail("push-1.js")),
    "event uden fejl på": ({ target }) => target.dispatch("vite:preloadError"),
    css: ({ target }) => target.dispatch("vite:preloadError", { payload: new Error("Unable to preload CSS for /assets/x.css") }),
    "uhåndteret afvisning": ({ target }) => target.dispatch("unhandledrejection", {
      reason: new TypeError("Importing a module script failed."), preventDefault() {},
    }),
  };
  for (const [name, trigger] of Object.entries(cases)) {
    const kit = setup();
    trigger(kit);
    await kit.advance(249);
    assert.equal(kit.state.reloads, 0, name);
    await kit.advance(1);
    assert.equal(kit.state.reloads, 1, name);
  }
});

test("en ny fejl under nettjekket får sit eget tjek, hvis det første siger nej", async () => {
  const first = deferred();
  const { state, advance, fail } = setup({ probe: (count) => (count === 1 ? first.promise : Promise.resolve({ ok: true })) });
  assert.throws(() => fail("A-direct.js"));
  await advance(250);
  assert.throws(() => fail("B-direct.js"));
  await advance(250);
  first.reject(new TypeError("Load failed"));
  await advance(0);
  assert.equal(state.reloads, 1);
});

test("filen når frem efter loftet, mens spilleren har ugemt arbejde: ingen genindlæsning, når der gemmes", async () => {
  __resetReloadGateForTests();
  const release = acquireReloadBlock(RELOAD_BLOCK_REASONS.DIRTY);
  const { state, advance, fail, untouched } = setup();
  const second = deferred();
  let calls = 0;
  const loading = loadWithRetry(async () => (++calls === 1 ? fail("Late-1.js") : second.promise), ANSWERS);
  await advance(250 + RETRY_CAP);
  second.resolve(MODULE);
  await loading;
  release();
  await advance(1000);
  assert.equal(state.reloads, 0);
  untouched();
  // Redningen er der stadig bagefter.
  assert.throws(() => fail("Next-1.js"));
  await advance(250);
  assert.equal(state.reloads, 1);
  __resetReloadGateForTests();
});

test("en fil, der fejler, mens der ventes på et gem, genindlæses efter gemmet", async () => {
  __resetReloadGateForTests();
  const release = acquireReloadBlock(RELOAD_BLOCK_REASONS.DIRTY);
  const { state, advance, fail } = setup();
  const second = deferred();
  let calls = 0;
  const loading = loadWithRetry(async () => (++calls === 1 ? fail("Late-2.js") : second.promise), ANSWERS);
  await advance(250 + RETRY_CAP);
  assert.throws(() => fail("Gone-2.js"));
  await advance(250);
  second.resolve(MODULE);
  await loading;
  assert.equal(state.reloads, 0);
  release();
  await advance(0);
  assert.equal(state.reloads, 1);
  __resetReloadGateForTests();
});

test("to importer med samme CSS-fejl: den uden nyt forsøg får stadig sin genindlæsning", async () => {
  const { state, advance, target } = setup();
  const shared = new Error("Unable to preload CSS for /assets/shared.css");
  const failShared = () => { target.dispatch("vite:preloadError", { payload: shared }); throw shared; };
  let calls = 0;
  const loading = loadWithRetry(async () => (++calls === 1 ? failShared() : MODULE), ANSWERS);
  assert.throws(failShared);
  await loading;
  await advance(250);
  assert.equal(state.reloads, 1);
});

test("porten åbner i samme øjeblik, genindlæsningen udskydes: redningen går ikke tabt", async () => {
  // Et signal fra en tidligere prøve ville ellers åbne porten, før fejlen kommer.
  __resetRecoveryDeferredForTests();
  __resetReloadGateForTests();
  const release = acquireReloadBlock(RELOAD_BLOCK_REASONS.DIRTY);
  const { state, advance, fail } = setup();
  const stop = onRecoveryDeferred(() => release());
  assert.throws(() => fail("Gone-3.js"));
  await advance(250);
  assert.equal(state.reloads, 1);
  stop();
  __resetRecoveryDeferredForTests();
  __resetReloadGateForTests();
});

// En import, siden ikke har brug for, melder selv, at dens fejl ikke kræver en genindlæsning.
const optional = (load: () => Promise<unknown>) => importWithoutReload(load).then(() => "hentet", () => "fejlede");

test("en import, siden ikke har brug for, genindlæser ikke, og intet forsøg er brugt", async () => {
  const { state, advance, fail, untouched } = setup();
  assert.equal(await optional(async () => fail("alarm.js")), "fejlede", "den, der spurgte, får stadig fejlen");
  await advance(RETRY_CAP * 2);
  assert.equal(state.reloads, 0);
  untouched();
});

test("samme import uden meldingen genindlæser som i dag", async () => {
  const { state, advance, fail } = setup();
  await assert.rejects((async () => fail("alarm.js"))());
  await advance(RETRY_CAP);
  assert.equal(state.reloads, 1);
});

test("en anden fil, siden har brug for, bliver stadig reddet", async () => {
  const { state, advance, fail } = setup();
  await optional(async () => fail("alarm.js"));
  await assert.rejects(loadWithRetry(async () => fail("Gone.js"), ANSWERS));
  await advance(RETRY_CAP);
  assert.equal(state.reloads, 1);
});

for (const first of ["undtagelsen", "den nødvendige"]) {
  for (const kind of ["uden nyt forsøg", "med nyt forsøg"]) {
    test(`to importer deler samme fejl, ${first} først, ${kind}: siden bliver reddet`, async () => {
      const { target, state, advance } = setup();
      const shared = new TypeError("Unable to preload CSS for /assets/shared.css");
      const load = async () => { target.dispatch("vite:preloadError", { payload: shared }); throw shared; };
      const needed = () => (kind === "med nyt forsøg" ? loadWithRetry(load, ANSWERS) : load()).then(() => "hentet", () => "fejlede");
      const all = first === "undtagelsen" ? [optional(load), needed()] : [needed(), optional(load)];
      assert.deepEqual(await Promise.all(all), ["fejlede", "fejlede"]);
      await advance(RETRY_CAP);
      assert.equal(state.reloads, 1);
    });
  }
}

test("samme fejl igen senere fra en fil, siden har brug for, bliver reddet", async () => {
  const { target, state, advance } = setup();
  const shared = new TypeError("Unable to preload CSS for /assets/shared.css");
  const load = async () => { target.dispatch("vite:preloadError", { payload: shared }); throw shared; };
  await optional(load);
  await advance(5000);
  assert.equal(state.reloads, 0);
  await assert.rejects(load());
  await advance(RETRY_CAP);
  assert.equal(state.reloads, 1);
});

test("fanger ingen fejlen fra undtagelsen, virker det som i dag", async () => {
  const { target, state, advance, fail } = setup();
  await importWithoutReload(async () => fail("alarm.js")).catch((reason) => target.dispatch("unhandledrejection", { reason, preventDefault() {} }));
  await advance(RETRY_CAP);
  assert.equal(state.reloads, 1);
});

test("en hentning på forhånd, der fejler, genindlæser ikke; siden reddes, når filen skal bruges", async () => {
  const { state, advance, fail, untouched } = setup();
  const load = async () => fail("PhoneMenu-old.js");
  const result = await lazyWithRetry(load).preload() as { preloadError?: Error };
  assert.match(String(result.preloadError), /PhoneMenu-old/, "fejlen gives stadig videre som værdi");
  await advance(RETRY_CAP * 2);
  assert.equal(state.reloads, 0);
  untouched();
  await assert.rejects(loadWithRetry(load, ANSWERS));
  await advance(250);
  assert.equal(state.reloads, 1);
});

test("fejler det nye forsøg, mens siden forlades, reddes den, når spilleren går tilbage", async () => {
  const { target, state, advance, fail } = setup();
  const second = deferred();
  let calls = 0;
  const loading = loadWithRetry(async () => {
    if (++calls > 1) await second.promise;
    return fail("Gone-back.js");
  }, ANSWERS);
  await advance(1000);
  target.dispatch("pagehide");
  second.resolve();
  await assert.rejects(loading);
  await advance(1000);
  assert.equal(state.reloads, 0, "aldrig mens siden forlades");
  target.dispatch("pageshow");
  await advance(0);
  assert.equal(state.reloads, 1);
});

test("forlades siden under nettjekket, reddes den, når spilleren går tilbage", async () => {
  const first = deferred();
  const { target, state, advance, fail } = setup({ probe: (count) => (count === 1 ? first.promise : Promise.resolve({ ok: true })) });
  await assert.rejects(loadWithRetry(async () => fail("Gone-probe.js"), ANSWERS));
  await advance(250);
  target.dispatch("pagehide");
  first.resolve({ ok: true });
  await advance(0);
  assert.equal(state.reloads, 0);
  target.dispatch("pageshow");
  await advance(0);
  assert.equal(state.reloads, 1);
});

test("en afbrudt import uden nyt forsøg genindlæser stadig ikke, når spilleren går tilbage", async () => {
  const { target, state, advance, fail } = setup();
  assert.throws(() => fail("aborted.js"));
  target.dispatch("pagehide");
  await advance(1000);
  target.dispatch("pageshow");
  await advance(RETRY_CAP);
  assert.equal(state.reloads, 0);
});

const REFUSE_FIRST = { probe: (count: number) => (count === 1 ? Promise.reject(new TypeError("Load failed")) : Promise.resolve({ ok: true })) };

test("siger nettjekket nej ved loftet, prøves der igen, selv om forsøget aldrig svarer", async () => {
  const { state, advance, fail } = setup(REFUSE_FIRST);
  let calls = 0;
  void loadWithRetry(async () => (++calls === 1 ? fail("Hang-3.js") : new Promise(() => {})), ANSWERS);
  await advance(250 + RETRY_CAP);
  assert.equal(state.reloads, 0);
  await advance(RETRY_CAP);
  assert.equal(state.reloads, 1);
  await advance(RETRY_CAP * 5);
  assert.equal(state.reloads, 1);
});

test("siger nettjekket nej ved loftet, og fejler forsøget bagefter, reddes siden med det samme", async () => {
  const { state, advance, fail } = setup(REFUSE_FIRST);
  const second = deferred();
  let calls = 0;
  const loading = loadWithRetry(async () => {
    if (++calls > 1) await second.promise;
    return fail("Late-4.js");
  }, ANSWERS);
  await advance(250 + RETRY_CAP + 1000);
  assert.equal(state.reloads, 0);
  second.resolve();
  await assert.rejects(loading);
  await advance(0);
  assert.equal(state.reloads, 1);
});

test("er redningen brugt op, stopper tjekkene af nettet", async () => {
  const { target, state, advance, fail } = setup();
  assert.throws(() => fail("First.js"));
  await advance(250);
  assert.equal(state.reloads, 1);
  // Samme fane efter genindlæsningen: nøglen for udgaven er brugt.
  const next = setup({ storage: state.storage });
  let calls = 0;
  void loadWithRetry(async () => (++calls === 1 ? next.fail("Hang-5.js") : new Promise(() => {})), ANSWERS);
  await next.advance(250 + RETRY_CAP * 10);
  assert.equal(next.state.reloads, 0);
  assert.equal(next.state.probes, 1);
  target.dispatch("pagehide");
});

test("en melding, der blev givet, mens siden blev forladt, dækker ikke en senere fejl", async () => {
  const { target, state, advance } = setup();
  const shared = new TypeError("Unable to preload CSS for /assets/shared.css");
  const load = async () => { target.dispatch("vite:preloadError", { payload: shared }); throw shared; };
  target.dispatch("pagehide");
  await optional(load);
  target.dispatch("pageshow");
  await assert.rejects(load());
  await advance(RETRY_CAP);
  assert.equal(state.reloads, 1);
});

test("en del, siden kan undvære, prøves igen, men genindlæser aldrig siden", async () => {
  const { state, advance, fail, untouched } = setup();
  let calls = 0;
  await assert.rejects(loadOptionalWithRetry(async () => { calls += 1; return fail("clarityIntegration-old.js"); }, ANSWERS), /chunk reload needed/);
  await advance(RETRY_CAP * 3);
  assert.equal(calls, 2, "den får stadig sit nye forsøg");
  assert.equal(state.reloads, 0);
  untouched();
});

test("fejler den, mens siden forlades, genindlæses siden heller ikke, når spilleren går tilbage", async () => {
  const { target, state, advance, fail, untouched } = setup();
  const second = deferred();
  let calls = 0;
  const loading = loadOptionalWithRetry(async () => {
    if (++calls > 1) await second.promise;
    return fail("TrafficBeacon-old.js");
  }, ANSWERS);
  await advance(1000); // den første fejl er behandlet, og det nye forsøg er i gang
  target.dispatch("pagehide");
  second.resolve();
  await assert.rejects(loading);
  await advance(1000);
  target.dispatch("pageshow", { persisted: true });
  await advance(RETRY_CAP * 3);
  assert.equal(state.reloads, 0);
  untouched();
});

test("svarer dens nye forsøg aldrig, genindlæses siden ikke efter 15 sekunder", async () => {
  const { state, advance, fail } = setup();
  let calls = 0;
  void loadOptionalWithRetry(async () => (++calls === 1 ? fail("gaIntegration-old.js") : new Promise(() => {})), ANSWERS);
  await advance(RETRY_CAP * 3);
  assert.equal(calls, 2);
  assert.equal(state.reloads, 0);
});

test("en undværlig og en nødvendig import deler samme fejl: kun den nødvendige genindlæser siden", async () => {
  const { target, state, advance, untouched } = setup();
  const shared = new TypeError("Unable to preload CSS for /assets/shared.css");
  const load = async () => { target.dispatch("vite:preloadError", { payload: shared }); throw shared; };
  await assert.rejects(loadOptionalWithRetry(load, ANSWERS));
  await advance(RETRY_CAP * 2);
  assert.equal(state.reloads, 0, "den undværlige, også med samme fejl i begge forsøg");
  untouched();
  await assert.rejects(load());
  await advance(RETRY_CAP);
  assert.equal(state.reloads, 1);
});
