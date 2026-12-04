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

export type FilterValues = Record<string, unknown>;
export interface SavedFilter { id: string; name: string; filters: FilterValues }
export type SavedFiltersStatus = "idle" | "loading" | "server" | "local";
export interface SavedFiltersState { userId: string | null; status: SavedFiltersStatus; items: SavedFilter[]; leftover: number }
export type SaveOutcome = "saved" | "duplicate" | "limit" | "failed";
export interface ImportItem { client_id: string; name: string; filters: FilterValues }
export interface ImportResult { client_id: string; status: string }

export interface SavedFiltersBackend {
  list(): Promise<{ ok: boolean; status: number; available: boolean; filters: SavedFilter[] } | null>;
  create(name: string, filters: FilterValues): Promise<{ ok: boolean; status: number; item?: SavedFilter } | null>;
  remove(id: string): Promise<{ ok: boolean; status: number } | null>;
  importLocal(items: ImportItem[]): Promise<{ ok: boolean; status: number; results: ImportResult[] } | null>;
  local: {
    load(userId: string): SavedFilter[];
    add(userId: string, name: string, filters: FilterValues): SavedFilter[];
    remove(userId: string, id: string): SavedFilter[];
    archive(userId: string, ids: string[]): void;
  };
}

/**
 * Kun det der afviger fra sidens standard gemmes (og aldrig sidetal), så et
 * filter fra én side ikke bærer tomme felter med over på de andre.
 */
export function compactFilters(filters: FilterValues | null | undefined, defaults: FilterValues | null | undefined): FilterValues {
  const out: FilterValues = {};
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

export function createSavedFiltersStore(backend: SavedFiltersBackend) {
  let state: SavedFiltersState = { userId: null, status: "idle", items: [], leftover: 0 };
  const listeners = new Set<() => void>();
  let loading: Promise<void> | null = null;
  let loadingKey: string | null = null;
  /** Hæves af gem og slet, så en hentning der startede før, ikke overskriver dem. */
  let generation = 0;
  /** Id'er hvis sletning er undervejs: et list-svar må aldrig vise dem igen. */
  const deleting = new Set<string>();
  const visible = (fs: SavedFilter[] | undefined): SavedFilter[] => (fs ?? []).filter((f) => !deleting.has(f.id));
  let canWriteFor: { userId: string; canWrite: boolean } | null = null;

  function setState(next: SavedFiltersState) {
    state = next;
    for (const fn of listeners) fn();
  }

  function useLocal(userId: string) {
    setState({ userId, status: "local", items: backend.local.load(userId), leftover: 0 });
  }

  /**
   * Hent kontoens liste; med Pro flyttes enhedens v1-filtre først.
   * #9139: hentes igen ved hvert besøg (sidens mount), så filtre fra en anden
   * enhed dukker op uden fuld genindlæsning, og overskydende v1-filtre prøves
   * igen. Samtidige kald (flere komponenter på samme side) deler ét kald, og
   * listen der allerede vises, bliver stående mens den hentes igen.
   * @param canWrite aktiv Pro (flytning kræver Pro på serveren)
   */
  async function ensureLoaded(userId: string | null, canWrite: boolean, opts: { fresh?: boolean } = {}): Promise<void> {
    if (!userId) return;
    canWriteFor = { userId, canWrite };
    const key = `${userId}:${canWrite ? 1 : 0}`;
    // Samme nøgle deler det kørende kald. `fresh` (efter en sletning) venter på
    // det og henter så selv, så flytningen af overskydende filtre ikke sluges.
    if (loading && loadingKey === key && !opts.fresh) return loading;
    while (loading) {
      await loading;
      if (loading && loadingKey === key && !opts.fresh) return loading;
    }
    if (state.userId !== userId) setState({ userId, status: "loading", items: [], leftover: 0 });
    loadingKey = key;
    const startGen = generation;
    loading = (async () => {
      let res = await backend.list().catch(() => null);
      if (state.userId !== userId) return;
      if (!res || !res.ok) {
        // Netværk, 429-backoff eller 5xx (apiFetch kaster ikke, den svarer ok:false):
        // en kontoliste der allerede vises, bliver stående. Kun ved første hentning
        // vises enhedens liste, så intet forsvinder.
        if (state.status !== "server") useLocal(userId);
        return;
      }
      if (!res.available) { useLocal(userId); return; } // tabellen findes ikke endnu

      let leftover = 0;
      const local = canWrite ? backend.local.load(userId) : [];
      if (local.length > 0) {
        // v1-listen er nyeste først; ældste sendes først, så rækkefølgen bevares.
        const out = await backend.importLocal([...local].reverse().map((f) => ({ client_id: f.id, name: f.name, filters: f.filters }))).catch(() => null);
        if (out && out.ok) {
          const moved = out.results.filter((r) => MOVED.has(r.status)).map((r) => r.client_id);
          backend.local.archive(userId, moved);
          leftover = out.results.length - moved.length;
          const again = await backend.list().catch(() => null);
          if (again && again.ok && again.available) res = again;
        } else if (state.userId === userId) {
          // Netværk o.l.: intet ændres lokalt; næste besøg prøver igen.
          leftover = state.leftover;
        }
      }
      if (state.userId !== userId) return;
      // Et gem eller en sletning undervejs gør svaret forældet. Hent én gang til
      // (uden import), så et netop flyttet filter ikke mangler; er også det svar
      // forældet, beholdes den viste liste, og næste besøg henter igen.
      let items = visible(res.filters);
      if (generation !== startGen) {
        const retryGen = generation;
        const again = await backend.list().catch(() => null);
        if (state.userId !== userId) return;
        items = again && again.ok && again.available && generation === retryGen ? visible(again.filters) : state.items;
      }
      setState({ userId, status: "server", items, leftover });
    })().finally(() => { loading = null; loadingKey = null; });
    return loading;
  }

  async function save(name: string, filters: FilterValues): Promise<SaveOutcome> {
    const { userId, status } = state;
    if (!userId) return "failed";
    if (status === "local") {
      setState({ ...state, items: backend.local.add(userId, name, filters) });
      return "saved";
    }
    const res = await backend.create(name, filters).catch(() => null);
    if (state.userId !== userId) return "failed";
    const item = res?.ok ? res.item : undefined;
    if (item) {
      generation += 1; // kun et lykket gem gør en igangværende hentning forældet
      setState({ ...state, items: [item, ...state.items.filter((f) => f.id !== item.id)] });
      return "saved";
    }
    if (res?.status === 409) return "duplicate";
    if (res?.status === 422) return "limit";
    return "failed";
  }

  async function remove(id: string): Promise<boolean> {
    const { userId, status } = state;
    if (!userId) return false;
    if (status === "local") {
      setState({ ...state, items: backend.local.remove(userId, id) });
      return true;
    }
    generation += 1;
    deleting.add(id);
    const index = state.items.findIndex((f) => f.id === id);
    const removed = index >= 0 ? state.items[index] : null;
    setState({ ...state, items: state.items.filter((f) => f.id !== id) });
    const res = await backend.remove(id).catch(() => null);
    // #9139: et slettet id bliver i sættet, så et list-svar der krydser DELETE aldrig viser det igen.
    if (!res?.ok) deleting.delete(id);
    if (state.userId !== userId) return false;
    if (!res?.ok) {
      // #9139: kun det slettede filter sættes tilbage; et filter gemt imens bliver stående.
      if (removed && !state.items.some((f) => f.id === id)) {
        const items = [...state.items];
        items.splice(Math.min(index, items.length), 0, removed);
        setState({ ...state, items });
      }
    } else if (state.leftover > 0 && canWriteFor?.userId === userId) {
      // #9139: der er blevet plads, så enhedens overskydende filtre flyttes nu.
      void ensureLoaded(userId, canWriteFor.canWrite, { fresh: true });
    }
    return Boolean(res?.ok);
  }

  return {
    getState: (): SavedFiltersState => state,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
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

async function call(url: string, init: RequestInit = {}) {
  const { apiFetch, authHeaders } = await deps();
  const headers = await authHeaders({ json: Boolean(init.body) });
  if (!headers) return null;
  return apiFetch(url, { ...init, headers });
}

type Body = Record<string, unknown> | null | undefined;

const appBackend: SavedFiltersBackend = {
  async list() {
    const res = await call("/api/me/saved-filters");
    if (!res) return null;
    const body = res.data as Body;
    return { ok: res.ok, status: res.status, available: body?.available !== false, filters: Array.isArray(body?.filters) ? (body.filters as SavedFilter[]) : [] };
  },
  async create(name, filters) {
    const res = await call("/api/me/saved-filters", { method: "POST", body: JSON.stringify({ name, filters }) });
    if (!res) return null;
    return { ok: res.ok, status: res.status, item: (res.data as Body)?.item as SavedFilter | undefined };
  },
  async remove(id) {
    const res = await call(`/api/me/saved-filters/${encodeURIComponent(id)}`, { method: "DELETE" });
    return res ? { ok: res.ok, status: res.status } : null;
  },
  async importLocal(items) {
    const res = await call("/api/me/saved-filters/import", { method: "POST", body: JSON.stringify({ items }) });
    if (!res) return null;
    const results = (res.data as Body)?.results;
    return { ok: res.ok, status: res.status, results: Array.isArray(results) ? (results as ImportResult[]) : [] };
  },
  local: {
    load: (userId) => loadSavedFilters(userId) as SavedFilter[],
    add: (userId, name, filters) => addSavedFilter(userId, name, filters) as SavedFilter[],
    remove: (userId, id) => removeSavedFilter(userId, id) as SavedFilter[],
    archive: (userId, ids) => archiveMovedSavedFilters(userId, ids),
  },
};

const appStore = createSavedFiltersStore(appBackend);

/** Den fælles liste for den indloggede bruger. */
export function useSavedFilters({ userId, enabled, canWrite }: { userId: string | null; enabled: boolean; canWrite: boolean }) {
  const snapshot = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
  useEffect(() => {
    if (enabled && userId) void appStore.ensureLoaded(userId, canWrite);
  }, [enabled, userId, canWrite]);
  const save = useCallback((name: string, filters: FilterValues) => appStore.save(name, filters), []);
  const remove = useCallback((id: string) => appStore.remove(id), []);
  const mine: SavedFiltersState = snapshot.userId === userId ? snapshot : { userId, status: "idle", items: [], leftover: 0 };
  return { ...mine, save, remove };
}
