// #9116 · Gemte filtre på kontoen (GET/POST/DELETE /api/me/saved-filters).
//
// Ejer 3/12 + 4/12: filtrene følger spilleren på alle enheder og deles af
// Rytterdatabasen, Auktioner og Transfermarkedet (én fælles liste). Serveren er
// sandheden. v1's localStorage-liste (savedRiderFilters.js) flyttes til kontoen
// ved første besøg med Pro, uden besked ("stille flytning"); en flyttet post
// arkiveres lokalt i stedet for at blive slettet. Kun hvis der ikke er plads
// (over 10) bliver resten liggende på enheden, og UI'et viser en kort note.
//
// Tre tilstande for listen:
//   "server" — kontoens liste (normaltilstanden).
//   "local"  — serveren kan ikke gemme endnu (tabellen er ikke migreret) eller
//              kunne ikke nås: v1-adfærd på enheden, så intet forsvinder.
//   "idle"/"loading" — intet vist endnu.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  loadSavedFilters, addSavedFilter, removeSavedFilter, archiveMovedSavedFilters,
} from "./savedRiderFilters.js";

/**
 * Kun det der afviger fra sidens standard gemmes (og aldrig sidetal), så et
 * filter fra én side ikke bærer tomme felter med over på de andre.
 * @param {Record<string, unknown>} filters
 * @param {Record<string, unknown>} defaults
 */
export function compactFilters(filters, defaults) {
  const out = {};
  for (const [key, value] of Object.entries(filters ?? {})) {
    if (key === "page") continue;
    if (defaults && Object.prototype.hasOwnProperty.call(defaults, key) && defaults[key] === value) continue;
    if (value === "" || value == null) continue;
    out[key] = value;
  }
  return out;
}

/** Statusser fra /import der betyder "ligger nu på kontoen". */
const MOVED = new Set(["imported", "already"]);

/**
 * @typedef {{ id: string, name: string, filters: Record<string, unknown> }} SavedFilter
 * @typedef {{ userId: string|null, status: "idle"|"loading"|"server"|"local", items: SavedFilter[], leftover: number }} SavedFiltersState
 * @typedef {{
 *   list(): Promise<{ ok: boolean, status: number, available: boolean, filters: SavedFilter[] } | null>,
 *   create(name: string, filters: object): Promise<{ ok: boolean, status: number, item?: SavedFilter } | null>,
 *   remove(id: string): Promise<{ ok: boolean, status: number } | null>,
 *   importLocal(items: Array<{ client_id: string, name: string, filters: object }>): Promise<{ ok: boolean, status: number, results: Array<{ client_id: string, status: string }> } | null>,
 *   local: { load(userId: string): SavedFilter[], add(userId: string, name: string, filters: object): SavedFilter[], remove(userId: string, id: string): SavedFilter[], archive(userId: string, ids: string[]): void },
 * }} SavedFiltersBackend
 */

/** @param {SavedFiltersBackend} backend */
export function createSavedFiltersStore(backend) {
  /** @type {SavedFiltersState} */
  let state = { userId: null, status: "idle", items: [], leftover: 0 };
  const listeners = new Set();
  let loading = null;
  let loadedKey = null;

  function setState(next) {
    state = next;
    for (const fn of listeners) fn();
  }

  function useLocal(userId) {
    setState({ userId, status: "local", items: backend.local.load(userId), leftover: 0 });
  }

  /**
   * Hent kontoens liste; med Pro flyttes enhedens v1-filtre først.
   * @param {string|null} userId
   * @param {boolean} canWrite aktiv Pro (flytning kræver Pro på serveren)
   */
  async function ensureLoaded(userId, canWrite) {
    if (!userId) return;
    const key = `${userId}:${canWrite ? 1 : 0}`;
    if (loading) { await loading; if (loadedKey === key) return; }
    if (loadedKey === key) return;
    if (state.userId !== userId) setState({ userId, status: "loading", items: [], leftover: 0 });
    loading = (async () => {
      let res = await backend.list().catch(() => null);
      if (state.userId !== userId) return;
      if (!res || !res.ok || !res.available) { useLocal(userId); loadedKey = res && res.ok ? key : null; return; }

      let leftover = 0;
      const local = canWrite ? backend.local.load(userId) : [];
      if (local.length > 0) {
        // v1-listen er nyeste først; ældste sendes først, så rækkefølgen bevares.
        const out = await backend.importLocal([...local].reverse().map((f) => ({ client_id: f.id, name: f.name, filters: f.filters }))).catch(() => null);
        if (out && out.ok) {
          const moved = out.results.filter((r) => MOVED.has(r.status)).map((r) => r.client_id);
          backend.local.archive(userId, moved);
          leftover = out.results.length - moved.length;
          res = (await backend.list().catch(() => null)) ?? res;
        } else {
          // Ikke flyttet nu (netværk o.l.): intet ændres lokalt; næste besøg prøver igen.
          leftover = 0;
        }
      }
      if (state.userId !== userId) return;
      loadedKey = key;
      setState({ userId, status: "server", items: res.filters ?? [], leftover });
    })().finally(() => { loading = null; });
    return loading;
  }

  /** @returns {Promise<"saved"|"duplicate"|"limit"|"failed">} */
  async function save(name, filters) {
    const { userId, status } = state;
    if (!userId) return "failed";
    if (status === "local") {
      setState({ ...state, items: backend.local.add(userId, name, filters) });
      return "saved";
    }
    const res = await backend.create(name, filters).catch(() => null);
    if (state.userId !== userId) return "failed";
    if (res?.ok && res.item) {
      setState({ ...state, items: [res.item, ...state.items.filter((f) => f.id !== res.item.id)] });
      return "saved";
    }
    if (res?.status === 409) return "duplicate";
    if (res?.status === 422) return "limit";
    return "failed";
  }

  /** @returns {Promise<boolean>} */
  async function remove(id) {
    const { userId, status } = state;
    if (!userId) return false;
    if (status === "local") {
      setState({ ...state, items: backend.local.remove(userId, id) });
      return true;
    }
    const before = state.items;
    setState({ ...state, items: before.filter((f) => f.id !== id) });
    const res = await backend.remove(id).catch(() => null);
    if (!res?.ok && state.userId === userId) setState({ ...state, items: before });
    return Boolean(res?.ok);
  }

  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    ensureLoaded,
    save,
    remove,
  };
}

// ── Appens lager ──────────────────────────────────────────────────────────

// Klienten hentes dynamisk (samme greb som userUiPrefs.ts): de rene funktioner
// her testes i node uden at trække supabase-klienten med ind.
async function deps() {
  const [{ apiFetch }, { authHeaders }] = await Promise.all([import("./apiFetch.ts"), import("./supabase.ts")]);
  return { apiFetch, authHeaders };
}

async function call(url, init = {}) {
  const { apiFetch, authHeaders } = await deps();
  const headers = await authHeaders({ json: Boolean(init.body) });
  if (!headers) return null;
  return apiFetch(url, { ...init, headers });
}

/** @type {SavedFiltersBackend} */
const appBackend = {
  async list() {
    const res = await call("/api/me/saved-filters");
    if (!res) return null;
    const body = /** @type {any} */ (res.data);
    return { ok: res.ok, status: res.status, available: body?.available !== false, filters: Array.isArray(body?.filters) ? body.filters : [] };
  },
  async create(name, filters) {
    const res = await call("/api/me/saved-filters", { method: "POST", body: JSON.stringify({ name, filters }) });
    if (!res) return null;
    return { ok: res.ok, status: res.status, item: /** @type {any} */ (res.data)?.item };
  },
  async remove(id) {
    const res = await call(`/api/me/saved-filters/${encodeURIComponent(id)}`, { method: "DELETE" });
    return res ? { ok: res.ok, status: res.status } : null;
  },
  async importLocal(items) {
    const res = await call("/api/me/saved-filters/import", { method: "POST", body: JSON.stringify({ items }) });
    if (!res) return null;
    const results = /** @type {any} */ (res.data)?.results;
    return { ok: res.ok, status: res.status, results: Array.isArray(results) ? results : [] };
  },
  local: {
    load: loadSavedFilters,
    add: addSavedFilter,
    remove: removeSavedFilter,
    archive: (userId, ids) => archiveMovedSavedFilters(userId, ids),
  },
};

const appStore = createSavedFiltersStore(appBackend);

/**
 * Den fælles liste for den indloggede bruger.
 * @param {{ userId: string|null, enabled: boolean, canWrite: boolean }} opts
 */
export function useSavedFilters({ userId, enabled, canWrite }) {
  const snapshot = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
  useEffect(() => {
    if (enabled && userId) void appStore.ensureLoaded(userId, canWrite);
  }, [enabled, userId, canWrite]);
  const save = useCallback((name, filters) => appStore.save(name, filters), []);
  const remove = useCallback((id) => appStore.remove(id), []);
  const mine = snapshot.userId === userId ? snapshot : { userId, status: "idle", items: [], leftover: 0 };
  return { ...mine, save, remove };
}
