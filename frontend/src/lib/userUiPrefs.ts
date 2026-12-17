// #7778 · Visningsvalg gemt paa brugeren (GET/PUT /api/me/ui-prefs).
//
// Ejer 12/11 (valg 6): fx "Skjul rute" paa loebssiden huskes paa brugeren, paa
// tvaers af etaper, sider og enheder. Serveren er sandheden; localStorage er kun
// en hurtig kopi, saa siden kan tegne det rigtige valg i foerste frame, foer
// serverens svar er landet.
//
// Ét lager for hele appen. Tre regler holder det korrekt:
//   1. Et valg spilleren traeffer, mens serverens svar er paa vej, vinder over svaret.
//   2. Skrivninger koeres én ad gangen, og et valg der allerede er afloest, sendes
//      ikke: det sidste valg er altid det, serveren ender med.
//   3. Lageret og den lokale kopi tilhoerer én bruger. Logger en anden ind uden
//      genindlaesning, ryddes valgene, og svar til den forrige bruger smides vaek.
//   4. #9329: en tekst med flere valg i (tabellernes kolonner) aendres med `update`, aldrig
//      med `set`. Den skriver foerst, naar kontoens tekst er laest, og fletter kun den ene
//      aendring ind, saa et tryk paa en enhed uden kopi aldrig overskriver resten af valget.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { TABLE_PREF_KEYS, type TablePrefKey } from "./tableRegistry.ts";

/** Spejler backend/lib/userUiPrefs.js UI_PREF_SCHEMA. */
export const UI_PREF_SCHEMA = {
  race_route_hidden: "boolean",
  // #9074/#9466: hver tabels skjulte kolonner og rækkefølge, kommasepareret ("" = standarden).
  ...(Object.fromEntries(TABLE_PREF_KEYS.map((key) => [key, "string"])) as Record<TablePrefKey, "string">),
} as const;
export type UiPrefKey = keyof typeof UI_PREF_SCHEMA;
type UiPrefTypeOf<T> = T extends "boolean" ? boolean : T extends "string" ? string : never;
export type UiPrefValue<K extends UiPrefKey> = UiPrefTypeOf<(typeof UI_PREF_SCHEMA)[K]>;
export type UiPrefs = { [K in UiPrefKey]?: UiPrefValue<K> };
/** Spejler backendens UI_PREF_STRING_MAX: længere tekst gemmes ikke. */
export const UI_PREF_STRING_MAX = 1000;
export const UI_PREFS_LOCAL_KEY = "cz_ui_prefs_v1";

/** "saved" = serveren har valget; "local" = kun paa denne enhed (serveren kan ikke gemme endnu). */
export type UiPrefSaveState = "idle" | "saving" | "saved" | "local" | "failed" | "too_long";

interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void }

/** Den lokale kopi og den bruger den tilhoerer (null = ukendt, fx en kopi uden ejer). */
export interface LocalUiPrefs { userId: string | null; prefs: UiPrefs }

export function parseUiPrefs(raw: unknown): UiPrefs {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: UiPrefs = {};
  for (const key of Object.keys(UI_PREF_SCHEMA) as UiPrefKey[]) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value !== UI_PREF_SCHEMA[key]) continue;
    if (typeof value === "string" && value.length > UI_PREF_STRING_MAX) continue;
    (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

function defaultStorage(): StorageLike | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

export function readLocalUiPrefs(storage: StorageLike | null = defaultStorage()): LocalUiPrefs {
  try {
    const raw = storage?.getItem(UI_PREFS_LOCAL_KEY);
    if (!raw) return { userId: null, prefs: {} };
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "prefs" in parsed) {
      const { userId, prefs } = parsed as { userId?: unknown; prefs?: unknown };
      return { userId: typeof userId === "string" ? userId : null, prefs: parseUiPrefs(prefs) };
    }
    // En kopi uden ejer (det oprindelige format): kun valgene.
    return { userId: null, prefs: parseUiPrefs(parsed) };
  } catch {
    return { userId: null, prefs: {} };
  }
}

export function writeLocalUiPrefs(copy: LocalUiPrefs, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(UI_PREFS_LOCAL_KEY, JSON.stringify({ userId: copy.userId, prefs: parseUiPrefs(copy.prefs) }));
  } catch { /* privat tilstand: kopien er kun en genvej */ }
}

/**
 * Serverens svar flettet ind i den lokale kopi. Serveren vinder for hver noegle
 * den kender; en noegle serveren ikke har (aldrig gemt der) beholder den lokale
 * kopi, saa et valg gemt foer tabellen fandtes ikke forsvinder.
 */
export function mergeServerPrefs(local: UiPrefs, server: UiPrefs): UiPrefs {
  return { ...local, ...server };
}

// ── Lageret ───────────────────────────────────────────────────────────────

/** Det lageret taler med; i appen serveren og localStorage, i tests forfalskninger. */
export interface UiPrefsBackend {
  storage: StorageLike | null;
  /** Den indloggede bruger, eller null uden session. */
  getUserId(): Promise<string | null>;
  /** null = intet svar (ingen session eller netvaerksfejl). */
  fetchPrefs(): Promise<{ ok: boolean; available: boolean; prefs: unknown } | null>;
  putPref<K extends UiPrefKey>(key: K, value: UiPrefValue<K>): Promise<"saved" | "local" | "failed">;
}

/** Én aendring af en tekst: får det gemte (undefined = aldrig gemt) og giver den nye tekst. */
export type UiPrefChange = (stored: string | undefined) => string;
/** Noegler, hvis vaerdi er en tekst med flere valg i. */
export type UiPrefTextKey = { [K in UiPrefKey]: UiPrefValue<K> extends string ? K : never }[UiPrefKey];
/** Ventetiden foer hvert nyt forsoeg paa at hente og gemme. */
const RETRY_AFTER_MS: readonly number[] = [1000, 3000];

export interface UiPrefsState {
  userId: string | null;
  prefs: UiPrefs;
  saveState: Partial<Record<UiPrefKey, UiPrefSaveState>>;
}

export interface UiPrefsStore {
  getState(): UiPrefsState;
  subscribe(fn: () => void): () => void;
  /** Hent serverens valg for den indloggede bruger (én gang pr. bruger). */
  ensureLoaded(): Promise<void>;
  set<K extends UiPrefKey>(key: K, value: UiPrefValue<K>): Promise<UiPrefSaveState>;
  /** Regel 4: aendr en tekst. Svaret kommer, naar valget er gemt, eller alle forsoeg er brugt. */
  update(key: UiPrefTextKey, change: UiPrefChange): Promise<UiPrefSaveState>;
  /** Proev igen med alt, der ikke blev gemt. */
  retry(): Promise<void>;
}

export function createUiPrefsStore(backend: UiPrefsBackend, retryAfter: readonly number[] = RETRY_AFTER_MS): UiPrefsStore {
  const local = readLocalUiPrefs(backend.storage);
  let state: UiPrefsState = { userId: local.userId, prefs: local.prefs, saveState: {} };
  const listeners = new Set<() => void>();
  let loadedFor: string | null = null;
  let loading: Promise<void> | null = null;
  // Noegler spilleren har aendret, siden den igangvaerende hentning startede (regel 1).
  let editedSinceLoad = new Set<UiPrefKey>();
  // Skrivekoeen (regel 2).
  let writeChain: Promise<unknown> = Promise.resolve();
  // Aendringer, der venter paa kontoens egen tekst (regel 4), og de igangvaerende forsoeg.
  let waiting = new Map<UiPrefTextKey, UiPrefChange[]>();
  const persisting = new Map<UiPrefTextKey, Promise<UiPrefSaveState>>();
  // Taeller op, hver gang en anden bruger overtager lageret (regel 3).
  let owner = 0;

  function setState(next: UiPrefsState) {
    state = next;
    for (const fn of listeners) fn();
  }

  function ensureLoaded(): Promise<void> {
    // En hentning er i gang: tjek bagefter igen, for brugeren kan have skiftet imens.
    if (loading) return loading.then(() => ensureLoaded());
    loading = (async () => {
      const userId = await backend.getUserId().catch(() => null);
      if (!userId || userId === loadedFor) return;
      // Regel 3: en anden brugers valg (i lageret og i kopien) gaelder ikke her.
      if (state.userId && state.userId !== userId) {
        const prefs: UiPrefs = {};
        if (loadedFor !== null) {
          owner += 1;
          waiting = new Map();
        }
        // Foer den foerste hentning er kun KOPIEN en andens; trykkene paa skaermen er brugerens egne.
        for (const [key, changes] of waiting) prefs[key] = changes.reduce<string | undefined>((text, change) => change(text), undefined);
        setState({ userId, prefs, saveState: {} });
        writeLocalUiPrefs({ userId, prefs }, backend.storage);
      } else if (state.userId !== userId) {
        setState({ ...state, userId });
      }
      editedSinceLoad = new Set();
      const res = await backend.fetchPrefs().catch(() => null);
      // Brugeren skiftede undervejs: svaret er den forriges og smides vaek.
      const nowUser = await backend.getUserId().catch(() => null);
      if (state.userId !== userId || nowUser !== userId) return;
      if (!res || !res.ok) return; // proeves igen ved naeste visning
      loadedFor = userId;
      const queued = waiting;
      waiting = new Map();
      if (!res.available) return;
      const server = parseUiPrefs(res.prefs);
      for (const key of editedSinceLoad) delete server[key];
      const prefs = mergeServerPrefs(state.prefs, server);
      const saveState = { ...state.saveState };
      // Regel 4: kontoens tekst er udgangspunktet, og de ventende aendringer laegges ovenpaa.
      for (const [key, changes] of queued) {
        if (server[key] === undefined) continue;
        let text = server[key];
        for (const change of changes) {
          const next = change(text);
          if (next.length <= UI_PREF_STRING_MAX) text = next;
          else saveState[key] = "too_long";
        }
        prefs[key] = text;
      }
      writeLocalUiPrefs({ userId, prefs }, backend.storage);
      setState({ ...state, prefs, saveState });
      for (const key of queued.keys()) void persist(key);
    })().finally(() => { loading = null; });
    return loading;
  }

  function set<K extends UiPrefKey>(key: K, value: UiPrefValue<K>): Promise<UiPrefSaveState> {
    const userId = state.userId;
    editedSinceLoad.add(key);
    const prefs = { ...state.prefs, [key]: value };
    writeLocalUiPrefs({ userId, prefs }, backend.storage);
    setState({ ...state, prefs, saveState: { ...state.saveState, [key]: "saving" } });
    const isLatest = () => state.userId === userId && state.prefs[key] === value;
    const run = writeChain.then(async (): Promise<UiPrefSaveState | null> => {
      // Et nyere valg staar i koeen efter dette og sender den nyeste vaerdi.
      if (!isLatest()) return null;
      return backend.putPref(key, value).catch(() => "failed" as const);
    });
    writeChain = run.catch(() => undefined);
    return run.then((result) => {
      if (result === null) return state.saveState[key] ?? "idle";
      if (isLatest()) setState({ ...state, saveState: { ...state.saveState, [key]: result } });
      return result;
    });
  }

  const mark = (key: UiPrefKey, next: UiPrefSaveState): UiPrefSaveState => {
    if (state.saveState[key] !== next) setState({ ...state, saveState: { ...state.saveState, [key]: next } });
    return next;
  };

  /** Hent kontoens valg, hvis det mangler, og gem derefter. Ét forloeb ad gangen pr. noegle. */
  function persist(key: UiPrefTextKey): Promise<UiPrefSaveState> {
    const running = persisting.get(key);
    if (running) return running;
    const mine = owner;
    const run = (async (): Promise<UiPrefSaveState> => {
      let failures = 0;
      for (;;) {
        await ensureLoaded();
        if (owner !== mine) return "idle";
        let result: "saved" | "local" | "failed" = "failed";
        const value = state.prefs[key];
        if (loadedFor !== null && loadedFor === state.userId && value !== undefined) {
          const put = writeChain.then(() => (owner === mine ? backend.putPref(key, value) : ("failed" as const))).catch(() => "failed" as const);
          writeChain = put;
          result = await put;
          if (owner !== mine) return "idle";
          // Et nyt valg kom til imens: gem ogsaa det.
          if (result === "saved" && state.prefs[key] !== value) {
            failures = 0;
            continue;
          }
        }
        // En aendring, der ikke kunne vaere der efter fletningen, er stadig ikke gemt.
        if (result !== "failed") return state.saveState[key] === "too_long" ? "too_long" : mark(key, result);
        if (failures >= retryAfter.length) return mark(key, "failed");
        const wait = retryAfter[failures];
        failures += 1;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    })().finally(() => persisting.delete(key));
    persisting.set(key, run);
    return run;
  }

  function update(key: UiPrefTextKey, change: UiPrefChange): Promise<UiPrefSaveState> {
    const stored = state.prefs[key];
    const value = change(stored);
    if (value.length > UI_PREF_STRING_MAX) return Promise.resolve(mark(key, "too_long"));
    if (loadedFor === null || loadedFor !== state.userId) waiting.set(key, [...(waiting.get(key) ?? []), change]);
    const prefs = { ...state.prefs, [key]: value };
    writeLocalUiPrefs({ userId: state.userId, prefs }, backend.storage);
    setState({ ...state, prefs, saveState: { ...state.saveState, [key]: "saving" } });
    return persist(key);
  }

  async function retry(): Promise<void> {
    const failed = (Object.keys(state.saveState) as UiPrefTextKey[]).filter(
      (key) => UI_PREF_SCHEMA[key] === "string" && (state.saveState[key] === "failed" || state.saveState[key] === "local"),
    );
    for (const key of failed) mark(key, "saving");
    await Promise.all(failed.map(persist));
  }

  return {
    getState: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    ensureLoaded,
    set,
    update,
    retry,
  };
}

// ── Appens lager ──────────────────────────────────────────────────────────

// Klienten hentes dynamisk (samme greb som RiderNameIcon): de rene funktioner
// her testes i node uden at traekke supabase-klienten med ind.
async function deps() {
  const [{ apiFetch }, { authHeaders, getSession }] = await Promise.all([import("./apiFetch.ts"), import("./supabase.ts")]);
  return { apiFetch, authHeaders, getSession };
}

const appBackend: UiPrefsBackend = {
  storage: defaultStorage(),
  async getUserId() {
    const { getSession } = await deps();
    const { data } = await getSession();
    return data?.session?.user?.id ?? null;
  },
  async fetchPrefs() {
    const { apiFetch, authHeaders } = await deps();
    const headers = await authHeaders({ json: false });
    if (!headers) return null;
    const res = await apiFetch("/api/me/ui-prefs", { headers });
    const body = res.data as { prefs?: unknown; available?: boolean } | null;
    return { ok: res.ok, available: body?.available !== false, prefs: body?.prefs };
  },
  async putPref(key, value) {
    const { apiFetch, authHeaders } = await deps();
    const headers = await authHeaders({ json: true });
    if (!headers) return "local";
    const res = await apiFetch("/api/me/ui-prefs", { method: "PUT", headers, body: JSON.stringify({ prefs: { [key]: value } }) });
    if (res.ok) return "saved";
    return res.status === 503 ? "local" : "failed";
  },
};

const appStore = createUiPrefsStore(appBackend);

/** Regel 4: aendr en tekst paa kontoen uden at overskrive resten af den. */
export const updateUiPref = (key: UiPrefTextKey, change: UiPrefChange): Promise<UiPrefSaveState> => appStore.update(key, change);
export const retryUiPrefs = (): Promise<void> => appStore.retry();
// Er forbindelsen tilbage, gemmes det, der ventede.
if (typeof window !== "undefined") window.addEventListener?.("online", () => void appStore.retry());

/**
 * [vaerdi, saet, gemme-status]. Vaerdien er den lokale kopi ved foerste frame og
 * serverens, saa snart den er hentet.
 */
/** `enabled = false` henter intet fra serveren (fx bag et slukket flag, så siden er som før på netværket). */
export function useUiPref<K extends UiPrefKey>(key: K, fallback: UiPrefValue<K>, enabled = true): [UiPrefValue<K>, (value: UiPrefValue<K>) => void, UiPrefSaveState] {
  const snapshot = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
  useEffect(() => { if (enabled) void appStore.ensureLoaded(); }, [enabled]);
  const set = useCallback((value: UiPrefValue<K>) => { void appStore.set(key, value); }, [key]);
  const value = snapshot.prefs[key];
  return [typeof value === UI_PREF_SCHEMA[key] ? (value as UiPrefValue<K>) : fallback, set, snapshot.saveState[key] ?? "idle"];
}

/** Er valget for nøglen endnu ikke kendt (hverken lokal kopi eller server)? */
export function useUiPrefKnown(key: UiPrefKey): boolean {
  const snapshot = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
  return snapshot.prefs[key] !== undefined;
}
