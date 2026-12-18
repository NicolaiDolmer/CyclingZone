// #7778 · Visningsvalg: serveren er sandheden, localStorage kun en hurtig kopi.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createUiPrefsStore, mergeServerPrefs, parseUiPrefs, readLocalUiPrefs, UI_PREFS_LOCAL_KEY, writeLocalUiPrefs,
  type UiPrefKey, type UiPrefsBackend,
} from "./userUiPrefs.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { data, getItem: (k: string) => (k in data ? data[k] : null), setItem: (k: string, v: string) => { data[k] = v; } };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** En forfalsket server: hvert kald venter, til testen slipper det. */
function fakeBackend(storage = memoryStorage()) {
  let userId: string | null = "user-a";
  const gets: Array<ReturnType<typeof deferred<{ ok: boolean; available: boolean; prefs: unknown }>>> = [];
  const puts: Array<{ key: UiPrefKey; value: boolean | string; done: ReturnType<typeof deferred<"saved">> }> = [];
  const serverWrites: Array<boolean | string> = [];
  const backend: UiPrefsBackend = {
    storage,
    getUserId: async () => userId,
    fetchPrefs: () => { const d = deferred<{ ok: boolean; available: boolean; prefs: unknown }>(); gets.push(d); return d.promise; },
    putPref: (key, value) => {
      const done = deferred<"saved">();
      puts.push({ key, value, done });
      return done.promise.then((r) => { serverWrites.push(value); return r; });
    },
  };
  return { backend, storage, gets, puts, serverWrites, setUser: (id: string | null) => { userId = id; } };
}

test("parseUiPrefs beholder kun kendte noegler med rigtig type", () => {
  assert.deepEqual(parseUiPrefs({ race_route_hidden: true, other: 1 }), { race_route_hidden: true });
  assert.deepEqual(parseUiPrefs({ race_route_hidden: "true" }), {});
  assert.deepEqual(parseUiPrefs(null), {});
  assert.deepEqual(parseUiPrefs([true]), {});
});

test("den lokale kopi taaler tom, ugyldig og manglende storage", () => {
  assert.deepEqual(readLocalUiPrefs(memoryStorage()), { userId: null, prefs: {} });
  assert.deepEqual(readLocalUiPrefs(memoryStorage({ [UI_PREFS_LOCAL_KEY]: "{not json" })), { userId: null, prefs: {} });
  assert.deepEqual(readLocalUiPrefs(null), { userId: null, prefs: {} });
  const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.deepEqual(readLocalUiPrefs(throwing), { userId: null, prefs: {} });
  assert.doesNotThrow(() => writeLocalUiPrefs({ userId: "u", prefs: { race_route_hidden: true } }, throwing));
});

test("skriv og laes den lokale kopi med ejer; en kopi uden ejer laeses stadig", () => {
  const storage = memoryStorage();
  writeLocalUiPrefs({ userId: "user-a", prefs: { race_route_hidden: true } }, storage);
  assert.deepEqual(readLocalUiPrefs(storage), { userId: "user-a", prefs: { race_route_hidden: true } });
  const legacy = memoryStorage({ [UI_PREFS_LOCAL_KEY]: JSON.stringify({ race_route_hidden: true }) });
  assert.deepEqual(readLocalUiPrefs(legacy), { userId: null, prefs: { race_route_hidden: true } });
});

test("serveren vinder over den lokale kopi for de noegler den kender", () => {
  assert.deepEqual(mergeServerPrefs({ race_route_hidden: true }, { race_route_hidden: false }), { race_route_hidden: false });
  assert.deepEqual(mergeServerPrefs({ race_route_hidden: true }, {}), { race_route_hidden: true });
});

test("serverens svar overskriver den lokale kopi, naar spilleren ikke har valgt imens", async () => {
  const f = fakeBackend(memoryStorage({ [UI_PREFS_LOCAL_KEY]: JSON.stringify({ userId: "user-a", prefs: { race_route_hidden: false } }) }));
  const store = createUiPrefsStore(f.backend);
  const load = store.ensureLoaded();
  await tick();
  f.gets[0].resolve({ ok: true, available: true, prefs: { race_route_hidden: true } });
  await load;
  assert.equal(store.getState().prefs.race_route_hidden, true);
  assert.deepEqual(readLocalUiPrefs(f.storage).prefs, { race_route_hidden: true });
});

test("et valg truffet mens hentningen er paa vej, vinder over det aeldre svar", async () => {
  const f = fakeBackend();
  const store = createUiPrefsStore(f.backend);
  const load = store.ensureLoaded();
  await tick();
  const saved = store.set("race_route_hidden", true);
  await tick();
  f.puts[0].done.resolve("saved");
  assert.equal(await saved, "saved");
  f.gets[0].resolve({ ok: true, available: true, prefs: { race_route_hidden: false } });
  await load;
  assert.equal(store.getState().prefs.race_route_hidden, true);
  assert.equal(store.getState().saveState.race_route_hidden, "saved");
});

test("hurtige skift: skrivningerne koeres i raekkefoelge, og serveren ender med det sidste valg", async () => {
  const f = fakeBackend();
  const store = createUiPrefsStore(f.backend);
  const first = store.set("race_route_hidden", true);
  await tick();
  const second = store.set("race_route_hidden", false);
  await tick();
  assert.equal(f.puts.length, 1, "den anden skrivning venter paa den foerste");
  f.puts[0].done.resolve("saved");
  await first;
  await tick();
  assert.equal(f.puts.length, 2);
  f.puts[1].done.resolve("saved");
  assert.equal(await second, "saved");
  assert.deepEqual(f.serverWrites, [true, false]);
  assert.equal(store.getState().prefs.race_route_hidden, false);
});

test("et afloest valg i koeen sendes ikke", async () => {
  const f = fakeBackend();
  const store = createUiPrefsStore(f.backend);
  void store.set("race_route_hidden", true);
  await tick();
  void store.set("race_route_hidden", false);
  const third = store.set("race_route_hidden", true);
  await tick();
  f.puts[0].done.resolve("saved");
  await tick(); await tick();
  assert.equal(f.puts.length, 2, "false er afloest af true og springes over");
  assert.equal(f.puts[1].value, true);
  f.puts[1].done.resolve("saved");
  assert.equal(await third, "saved");
  assert.deepEqual(f.serverWrites, [true, true]);
});

test("en ny bruger uden genindlaesning: den forriges valg ryddes og hentes paa ny", async () => {
  const f = fakeBackend();
  const store = createUiPrefsStore(f.backend);
  const loadA = store.ensureLoaded();
  await tick();
  f.gets[0].resolve({ ok: true, available: true, prefs: { race_route_hidden: true } });
  await loadA;
  assert.equal(store.getState().prefs.race_route_hidden, true);

  f.setUser("user-b");
  const loadB = store.ensureLoaded();
  await tick();
  assert.equal(store.getState().userId, "user-b");
  assert.equal(store.getState().prefs.race_route_hidden, undefined, "A's valg vises ikke for B");
  assert.equal(f.gets.length, 2, "B's valg hentes");
  f.gets[1].resolve({ ok: true, available: true, prefs: {} });
  await loadB;
  assert.equal(store.getState().prefs.race_route_hidden, undefined);
  assert.deepEqual(readLocalUiPrefs(f.storage), { userId: "user-b", prefs: {} });
});

test("en lokal kopi fra en anden bruger bruges ikke", async () => {
  const f = fakeBackend(memoryStorage({ [UI_PREFS_LOCAL_KEY]: JSON.stringify({ userId: "user-x", prefs: { race_route_hidden: true } }) }));
  const store = createUiPrefsStore(f.backend);
  const load = store.ensureLoaded();
  await tick();
  assert.equal(store.getState().prefs.race_route_hidden, undefined);
  f.gets[0].resolve({ ok: true, available: true, prefs: {} });
  await load;
  assert.equal(store.getState().prefs.race_route_hidden, undefined);
});

test("svaret til en bruger, der er logget ud imens, smides vaek", async () => {
  const f = fakeBackend();
  const store = createUiPrefsStore(f.backend);
  const loadA = store.ensureLoaded();
  await tick();
  // B logger ind og viser en side, mens A's hentning stadig er paa vej.
  f.setUser("user-b");
  const loadB = store.ensureLoaded();
  f.gets[0].resolve({ ok: true, available: true, prefs: { race_route_hidden: true } });
  await loadA;
  assert.equal(store.getState().prefs.race_route_hidden, undefined, "A's svar naar aldrig lageret");
  await tick(); await tick();
  assert.equal(store.getState().userId, "user-b");
  assert.equal(f.gets.length, 2, "B's valg hentes bagefter");
  f.gets[1].resolve({ ok: true, available: true, prefs: {} });
  await loadB;
  assert.equal(store.getState().prefs.race_route_hidden, undefined);
});

test("uden tabel (available: false) beholdes den lokale kopi, og hentningen proeves ikke igen", async () => {
  const f = fakeBackend(memoryStorage({ [UI_PREFS_LOCAL_KEY]: JSON.stringify({ userId: "user-a", prefs: { race_route_hidden: true } }) }));
  const store = createUiPrefsStore(f.backend);
  const load = store.ensureLoaded();
  await tick();
  f.gets[0].resolve({ ok: true, available: false, prefs: {} });
  await load;
  assert.equal(store.getState().prefs.race_route_hidden, true);
  await store.ensureLoaded();
  assert.equal(f.gets.length, 1);
});

test("#9466: hver tabels skjulte kolonner og rækkefølge læses; for lang tekst springes over", () => {
  const prefs = { table_hidden_columns_team: "salary", table_column_order_team: "age,rating" };
  assert.deepEqual(parseUiPrefs({ ...prefs, table_column_order_unknown: "a" }), prefs);
  assert.deepEqual(parseUiPrefs({ table_column_order_team: "x".repeat(1001) }), {});
});

// ── Regel 4 (#9329): ændringer flettes ind i kontoens egen tekst ────────────

const HIDDEN = "table_hidden_columns_team" as const;
const add = (key: string) => (text: string | undefined) => [text, key].filter(Boolean).join(",");
const server = (text?: string) => ({ ok: true, available: true, prefs: text === undefined ? {} : { [HIDDEN]: text } });

/** En server, hvor prøven selv bestemmer, hvornår hentning og skrivning lykkes. */
function accountBackend(stored: string | undefined, storage = memoryStorage()) {
  const account = {
    text: stored, userId: "user-a" as string | null, getFails: 0, putFails: 0, gets: 0, puts: [] as string[],
    expected: [] as unknown[],
  };
  const backend: UiPrefsBackend = {
    storage,
    getUserId: async () => account.userId,
    fetchPrefs: async () => {
      account.gets += 1;
      if (account.getFails > 0) { account.getFails -= 1; return null; }
      return server(account.text);
    },
    // Som serveren efter #9516: en skrivning bygget på en anden værdi end kontoens afvises.
    putPref: async (_key, value, expected) => {
      if (account.putFails > 0) { account.putFails -= 1; return "failed"; }
      account.expected.push(expected);
      if (expected !== undefined && (account.text ?? null) !== expected) return { conflict: server(account.text).prefs };
      account.text = String(value);
      account.puts.push(String(value));
      return "saved";
    },
  };
  return { account, store: createUiPrefsStore(backend, [0, 0]) };
}

test("#9329: første klik på en ny enhed venter på kontoens valg og overskriver det ikke", async () => {
  const { account, store } = accountBackend("salary,age");
  account.getFails = 1;
  await store.ensureLoaded(); // hentningen fejler, og enheden har ingen kopi
  const saved = store.update(HIDDEN, add("value"));
  assert.equal(store.getState().prefs[HIDDEN], "value", "skærmen følger klikket med det samme");
  assert.equal(await saved, "saved");
  assert.deepEqual(account.puts, ["salary,age,value"]);
  assert.equal(store.getState().prefs[HIDDEN], "salary,age,value");
});

test("#9329: kan kontoen slet ikke læses, skrives der intet; næste forsøg får begge ændringer med", async () => {
  const { account, store } = accountBackend("salary");
  account.getFails = 99;
  assert.equal(await store.update(HIDDEN, add("age")), "failed");
  assert.deepEqual(account.puts, []);
  assert.equal(store.getState().saveState[HIDDEN], "failed");
  account.getFails = 0;
  assert.equal(await store.update(HIDDEN, add("value")), "saved");
  assert.deepEqual(account.puts.at(-1), "salary,age,value");
});

test("#9329: en mislykket skrivning prøves igen, og «Prøv igen» gemmer det, der mangler", async () => {
  const { account, store } = accountBackend("");
  account.putFails = 2;
  assert.equal(await store.update(HIDDEN, add("age")), "saved");
  account.putFails = 3;
  assert.equal(await store.update(HIDDEN, add("value")), "failed");
  assert.equal(account.text, "age");
  assert.equal(store.getState().prefs[HIDDEN], "age,value", "valget bliver stående på skærmen");
  await store.retry();
  assert.equal(account.text, "age,value");
  assert.equal(store.getState().saveState[HIDDEN], "saved");
});

test("#9329: en for lang tekst siges højt og rører ikke det gemte", async () => {
  const { account, store } = accountBackend("age");
  await store.ensureLoaded();
  assert.equal(await store.update(HIDDEN, add("x".repeat(1000))), "too_long");
  assert.equal(store.getState().saveState[HIDDEN], "too_long");
  assert.equal(store.getState().prefs[HIDDEN], "age");
  assert.deepEqual(account.puts, []);
  // Passer den på enheden, men ikke sammen med kontoens, består kontoens.
  const other = accountBackend("y".repeat(990));
  assert.equal(await other.store.update(HIDDEN, add("x".repeat(60))), "too_long");
  assert.equal(other.account.text, "y".repeat(990));
});

test("#9329: hurtige klik gemmes i rækkefølge og ender med dem alle", async () => {
  const { account, store } = accountBackend("salary");
  const all = await Promise.all([store.update(HIDDEN, add("age")), store.update(HIDDEN, add("value")), store.update(HIDDEN, add("type"))]);
  assert.deepEqual(all, ["saved", "saved", "saved"]);
  assert.equal(account.text, "salary,age,value,type");
});

test("#9329: skifter brugeren, skrives den forriges valg aldrig til den nye", async () => {
  const { account, store } = accountBackend("salary");
  await store.ensureLoaded();
  account.userId = "user-b";
  account.text = "type";
  await store.update(HIDDEN, add("age"));
  assert.equal(account.text, "type");
  assert.equal(store.getState().prefs[HIDDEN], "type");
});

test("#9329: en andens kopi på enheden kommer ikke med, men brugerens eget klik gør", async () => {
  const storage = memoryStorage();
  writeLocalUiPrefs({ userId: "user-x", prefs: { [HIDDEN]: "gammel" } }, storage);
  const { account, store } = accountBackend(undefined, storage);
  assert.equal(await store.update(HIDDEN, add("age")), "saved");
  assert.equal(account.text, "age");
});

test("#9516: et klik på en enhed med en forældet kopi lægges oven på det, en anden enhed har gemt", async () => {
  // Codex' fund: A skjulte Alder, B gemte bagefter "salary,sprint" og fjernede A's valg.
  const { account, store } = accountBackend("salary");
  await store.ensureLoaded();
  account.text = "salary,age"; // enhed A gemmer imens
  assert.equal(await store.update(HIDDEN, add("sprint")), "saved");
  assert.equal(account.text, "salary,age,sprint");
  assert.equal(store.getState().prefs[HIDDEN], "salary,age,sprint", "skærmen viser begge enheders valg");
  assert.deepEqual(account.expected, ["salary", "salary,age"], "hver skrivning siger, hvad den bygger på");
});

test("#9516: et valg, der aldrig er gemt, sendes med null som forventning", async () => {
  const { account, store } = accountBackend(undefined);
  await store.ensureLoaded();
  assert.equal(await store.update(HIDDEN, add("age")), "saved");
  assert.deepEqual(account.expected, [null]);
});

test("#9516: bliver valget ved med at ændre sig et andet sted, gives der op uden at overskrive", async () => {
  const { account, store } = accountBackend("salary");
  await store.ensureLoaded();
  let other = 0;
  // En anden enhed gemmer før hver eneste skrivning herfra.
  Object.defineProperty(account, "text", {
    get: () => `salary,other${(other += 1)}`,
    set: () => assert.fail("må aldrig skrive oven i en anden enheds valg"),
    configurable: true,
  });
  assert.equal(await store.update(HIDDEN, add("age")), "failed");
  assert.equal(store.getState().saveState[HIDDEN], "failed");
});

test("#9466: klienten og serveren har samme nøgler, typer og loft", async () => {
  const [{ UI_PREF_SCHEMA, UI_PREF_STRING_MAX }, server] = await Promise.all([
    import("./userUiPrefs.ts"),
    import("../../../backend/lib/userUiPrefs.js"),
  ]);
  assert.deepEqual({ ...UI_PREF_SCHEMA }, { ...server.UI_PREF_SCHEMA });
  assert.equal(UI_PREF_STRING_MAX, server.UI_PREF_STRING_MAX);
});
