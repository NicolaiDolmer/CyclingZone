// #9116 · Lageret for gemte filtre på kontoen: stille flytning fra browseren uden
// tab, reserve til enheden når serveren ikke kan gemme, og fælles nøgler med backenden.
import test from "node:test";
import assert from "node:assert/strict";
import { createSavedFiltersStore, compactFilters, type SavedFilter, type ImportItem, type SavedFiltersBackend } from "./savedFilters.ts";
import { readFileSync } from "node:fs";

// RiderFilters.jsx (JSX) og backenden kan ikke importeres her; nøglerne læses af kilden.
const riderFiltersSrc = readFileSync(new URL("../components/RiderFilters.jsx", import.meta.url), "utf8");
const backendSrc = readFileSync(new URL("../../../backend/lib/userSavedFilters.js", import.meta.url), "utf8");
const defaultsBlock = riderFiltersSrc.slice(riderFiltersSrc.indexOf("export const DEFAULT_FILTERS = {"), riderFiltersSrc.indexOf("...makeStatDefaults()"));
const DEFAULT_KEYS = [...defaultsBlock.matchAll(/^\s{2}([a-z_]+):/gm)].map((m) => m[1]);
const backendBlock = backendSrc.slice(backendSrc.indexOf("BASE_FILTER_KEYS = Object.freeze(["), backendSrc.indexOf("]);", backendSrc.indexOf("BASE_FILTER_KEYS")));
const BACKEND_KEYS = new Set([...backendBlock.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]));
const DEFAULT_FILTERS = { q: "", sort: "value", sort_dir: "desc", rider_type: "", u25: false };

interface FakeOpts { server?: SavedFilter[]; local?: SavedFilter[]; available?: boolean; importStatus?: (it: ImportItem) => string; listFails?: boolean; removeFails?: boolean }
interface FakeCtl { listResult: null | { ok: false; status: number }; gate: Promise<void> | null; removeGate: Promise<void> | null }

function fakeBackend({ server = [], local = [], available = true, importStatus = () => "imported", listFails = false, removeFails = false }: FakeOpts = {}) {
  // listResult: det svar apiFetch giver ved netværksfejl/429 (ok:false, kaster ikke); gate: hold list() tilbage.
  const ctl: FakeCtl = { listResult: null, gate: null, removeGate: null };
  const calls: { imported: ImportItem[] | null; archived: string[] | null; lists: number } = { imported: null, archived: null, lists: 0 };
  let localList = [...local];
  const backend: SavedFiltersBackend = {
    async list() {
      calls.lists += 1;
      const snapshot = [...server];
      if (ctl.gate) await ctl.gate;
      if (listFails) return null;
      if (ctl.listResult) return { ...ctl.listResult, available: true, filters: [] };
      return { ok: true, status: 200, available, filters: snapshot };
    },
    async create(name, filters) {
      const item = { id: `s-${server.length + 1}`, name, filters };
      server.unshift(item);
      return { ok: true, status: 201, item };
    },
    async remove(id) {
      if (ctl.removeGate) await ctl.removeGate;
      if (removeFails) return { ok: false, status: 500 };
      const i = server.findIndex((f) => f.id === id);
      if (i >= 0) server.splice(i, 1);
      return { ok: true, status: 200 };
    },
    async importLocal(items) {
      calls.imported = items;
      const results = items.map((it) => {
        const status = importStatus(it);
        if (status === "imported") server.unshift({ id: `s-${it.client_id}`, name: it.name, filters: it.filters });
        return { client_id: it.client_id, status };
      });
      return { ok: true, status: 200, results };
    },
    local: {
      load: () => [...localList],
      add: (_u, name, filters) => { localList = [{ id: `l-${name}`, name, filters }, ...localList]; return [...localList]; },
      remove: (_u, id) => { localList = localList.filter((f) => f.id !== id); return [...localList]; },
      archive: (_u, ids) => { calls.archived = ids; localList = localList.filter((f) => !ids.includes(f.id)); },
    },
  };
  return { backend, calls, server, ctl, getLocal: () => localList };
}

test("compactFilters gemmer kun afvigelser fra sidens standard og aldrig sidetal", () => {
  const filters = { ...DEFAULT_FILTERS, rider_type: "climber", u25: true, page: 4 };
  assert.deepEqual(compactFilters(filters, DEFAULT_FILTERS), { rider_type: "climber", u25: true });
});

test("alle nøgler fra RiderFilters kan gemmes på serveren (fælles liste)", () => {
  assert.ok(DEFAULT_KEYS.length > 20, `fandt kun ${DEFAULT_KEYS.length} nøgler`);
  const missing = DEFAULT_KEYS.filter((k) => !BACKEND_KEYS.has(k));
  assert.deepEqual(missing, []);
});

test("stille flytning: lokale filtre flyttes, arkiveres og listen kommer fra kontoen", async () => {
  const { backend, calls, getLocal } = fakeBackend({
    server: [{ id: "s-0", name: "Old", filters: {} }],
    local: [{ id: "f-1", name: "A", filters: { u25: true } }, { id: "f-2", name: "B", filters: {} }],
  });
  const store = createSavedFiltersStore(backend);
  await store.ensureLoaded("u1", true);
  assert.deepEqual(calls.imported?.map((i) => i.client_id), ["f-2", "f-1"], "ældste først");
  assert.deepEqual([...(calls.archived ?? [])].sort(), ["f-1", "f-2"]);
  assert.deepEqual(getLocal(), []);
  const s = store.getState();
  assert.equal(s.status, "server");
  assert.equal(s.leftover, 0);
  assert.deepEqual(s.items.map((f) => f.name).sort(), ["A", "B", "Old"]);
});

test("over loftet: kun de flyttede arkiveres, resten bliver på enheden og tælles", async () => {
  const { backend, calls, getLocal } = fakeBackend({
    local: [{ id: "f-1", name: "A", filters: {} }, { id: "f-2", name: "B", filters: {} }],
    importStatus: (it) => (it.client_id === "f-2" ? "over_limit" : "imported"),
  });
  const store = createSavedFiltersStore(backend);
  await store.ensureLoaded("u1", true);
  assert.deepEqual(calls.archived, ["f-1"]);
  assert.deepEqual(getLocal().map((f) => f.id), ["f-2"]);
  assert.equal(store.getState().leftover, 1);
});

test("serveren kan ikke gemme endnu: enhedens liste bruges, intet flyttes", async () => {
  const { backend, calls } = fakeBackend({ available: false, local: [{ id: "f-1", name: "A", filters: {} }] });
  const store = createSavedFiltersStore(backend);
  await store.ensureLoaded("u1", true);
  assert.equal(store.getState().status, "local");
  assert.deepEqual(store.getState().items.map((f) => f.name), ["A"]);
  assert.equal(calls.imported, null);
  assert.equal(await store.save("B", {}), "saved");
  assert.deepEqual(store.getState().items.map((f) => f.name), ["B", "A"]);
});

test("netværksfejl: enhedens liste vises, intet arkiveres, næste besøg prøver igen", async () => {
  const fb = fakeBackend({ listFails: true, local: [{ id: "f-1", name: "A", filters: {} }] });
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  assert.equal(store.getState().status, "local");
  assert.equal(fb.calls.archived, null);
});

test("gem og slet på kontoen", async () => {
  const { backend, server } = fakeBackend();
  const store = createSavedFiltersStore(backend);
  await store.ensureLoaded("u1", true);
  assert.equal(await store.save("Climbers", { rider_type: "climber" }), "saved");
  assert.deepEqual(store.getState().items.map((f) => f.name), ["Climbers"]);
  const id = store.getState().items[0].id;
  assert.equal(await store.remove(id), true);
  assert.deepEqual(store.getState().items, []);
  assert.equal(server.length, 0);
});

test("#9139: hvert besøg henter listen igen, så filtre fra en anden enhed dukker op", async () => {
  const fb = fakeBackend();
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  assert.deepEqual(store.getState().items, []);
  fb.server.unshift({ id: "s-other", name: "From phone", filters: {} });
  await store.ensureLoaded("u1", true);
  assert.deepEqual(store.getState().items.map((f) => f.name), ["From phone"]);
});

test("#9139: samtidige kald på samme side deler ét kald", async () => {
  const fb = fakeBackend();
  const store = createSavedFiltersStore(fb.backend);
  await Promise.all([store.ensureLoaded("u1", true), store.ensureLoaded("u1", true)]);
  assert.equal(fb.calls.lists, 1);
});

test("#9139: når et filter slettes, flyttes enhedens overskydende filtre", async () => {
  let full = true;
  const fb = fakeBackend({
    server: [{ id: "s-1", name: "Old", filters: {} }],
    local: [{ id: "f-1", name: "A", filters: {} }],
    importStatus: () => (full ? "over_limit" : "imported"),
  });
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  assert.equal(store.getState().leftover, 1);
  full = false;
  assert.equal(await store.remove("s-1"), true);
  await store.ensureLoaded("u1", true); // venter på flytningen remove() startede
  assert.equal(store.getState().leftover, 0);
  assert.deepEqual(store.getState().items.map((f) => f.name), ["A"]);
  assert.deepEqual(fb.getLocal(), []);
});

test("#9139: fejler sletningen, kommer kun det slettede filter tilbage", async () => {
  const fb = fakeBackend({ server: [{ id: "s-1", name: "Keep", filters: {} }], removeFails: true });
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  const pending = store.remove("s-1");
  assert.equal(await store.save("New", {}), "saved");
  assert.equal(await pending, false);
  assert.deepEqual(store.getState().items.map((f) => f.name).sort(), ["Keep", "New"]);
});

test("#9139: netværksbump/429 (apiFetch svarer ok:false) skifter ikke kontolisten ud", async () => {
  const fb = fakeBackend({ server: [{ id: "s-1", name: "Kept", filters: {} }] });
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  fb.ctl.listResult = { ok: false, status: 0 };
  await store.ensureLoaded("u1", true);
  assert.equal(store.getState().status, "server");
  assert.deepEqual(store.getState().items.map((f) => f.name), ["Kept"]);
});

test("#9139: første hentning med ok:false viser enhedens liste, så intet forsvinder", async () => {
  const fb = fakeBackend({ local: [{ id: "f-1", name: "A", filters: {} }] });
  fb.ctl.listResult = { ok: false, status: 503 };
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  assert.equal(store.getState().status, "local");
  assert.deepEqual(store.getState().items.map((f) => f.name), ["A"]);
});

test("#9139: en sletning midt i en genhentning bliver ikke overskrevet af det gamle svar", async () => {
  const fb = fakeBackend({ server: [{ id: "s-1", name: "X", filters: {} }, { id: "s-2", name: "Y", filters: {} }] });
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  let open: () => void = () => {};
  fb.ctl.gate = new Promise<void>((r) => { open = r; });
  const reload = store.ensureLoaded("u1", true); // snapshot tages før sletningen
  assert.equal(await store.remove("s-1"), true);
  fb.ctl.gate = null;
  open();
  await reload;
  assert.deepEqual(store.getState().items.map((f) => f.name), ["Y"]);
});

test("#9139: to hurtige sletninger mens et overskydende filter flyttes, mister ikke det flyttede", async () => {
  let full = true;
  const fb = fakeBackend({
    server: [{ id: "s-1", name: "Old1", filters: {} }, { id: "s-2", name: "Old2", filters: {} }],
    local: [{ id: "f-1", name: "A", filters: {} }],
    importStatus: () => (full ? "over_limit" : "imported"),
  });
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  assert.equal(store.getState().leftover, 1);
  full = false;
  let open: () => void = () => {};
  const first = store.remove("s-1"); // starter en flytning (fresh)
  assert.equal(await first, true);
  fb.ctl.gate = new Promise<void>((r) => { open = r; });
  const second = store.remove("s-2"); // midt i flytningens hentning
  fb.ctl.gate = null;
  open();
  assert.equal(await second, true);
  await store.ensureLoaded("u1", true);
  assert.deepEqual(store.getState().items.map((f) => f.name), ["A"]);
  assert.deepEqual(fb.getLocal(), []);
});

test("#9139: et list-svar mens en sletning er undervejs, viser ikke det slettede filter igen", async () => {
  const fb = fakeBackend({ server: [{ id: "s-1", name: "X", filters: {} }, { id: "s-2", name: "Y", filters: {} }] });
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  let release: () => void = () => {};
  fb.ctl.removeGate = new Promise<void>((r) => { release = r; });
  const pending = store.remove("s-1"); // DELETE holdes tilbage; serveren har stadig X
  await store.ensureLoaded("u1", true); // svaret indeholder X
  assert.deepEqual(store.getState().items.map((f) => f.name), ["Y"]);
  fb.ctl.removeGate = null;
  release();
  assert.equal(await pending, true);
  assert.deepEqual(store.getState().items.map((f) => f.name), ["Y"]);
});

test("#9139: fejler en sletning der var holdt tilbage, kommer filteret tilbage", async () => {
  const fb = fakeBackend({ server: [{ id: "s-1", name: "X", filters: {} }], removeFails: true });
  const store = createSavedFiltersStore(fb.backend);
  await store.ensureLoaded("u1", true);
  let release: () => void = () => {};
  fb.ctl.removeGate = new Promise<void>((r) => { release = r; });
  const pending = store.remove("s-1");
  await store.ensureLoaded("u1", true);
  fb.ctl.removeGate = null;
  release();
  assert.equal(await pending, false);
  assert.deepEqual(store.getState().items.map((f) => f.name), ["X"]);
});
