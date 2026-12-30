// #9369: faner i samme browser deler svar på de kald, siden sender af sig selv.
//
// Hver åben fane sendte sine egne baggrundskald, og mange faner brugte derfor den plads, serveren
// holder til spilleren. Nu henter én fane ad gangen (Web Locks), og de andre læser dens svar fra
// localStorage, så længe det er friskt nok.
//
// - Nøglen indeholder spillerens id, og alt ryddes ved kontoskift: to konti deler aldrig et svar.
// - `notBefore`: efter en handling eller en ny besked godtages kun et svar, der er hentet bagefter.
//   Tal, spillerens egne handlinger eller nye beskeder ændrer (indbakke, forum), beder altid om et svar,
//   der er hentet efter kaldet selv. Så deles kun kald, som flere faner sender samtidig.
// - Beder to steder i samme fane om det samme, deler de ét kald, også når svaret er langsomt.
// - Kun vellykkede svar gemmes. En fejl gælder kun den fane, der fik den.
// - Mangler browseren Web Locks eller lager, hentes der som før.
import { apiFetch, type ApiFetchContext, type ApiFetchResult } from "./apiFetch.ts";
import { registerViewerCache } from "./viewerCacheRegistry.ts";

const PREFIX = "cz:tab-share:";
/** En fane, der hænger, må ikke holde de andre tilbage. Derefter henter fanen selv. */
const LOCK_WAIT_MS = 3000;
// Den fane, spilleren ser på, må ikke mærke, at en anden fane hænger.
const LOCK_WAIT_ON_SCREEN_MS = 300;
// Fanens eget kald får længere tid, så et langsomt svar ikke giver to kald. apiFetch har ingen tidsgrænse,
// så uden denne kunne et kald, der hænger, holde resten af siden tilbage i minutter.
const OWN_WAIT_MS = 3000;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
interface LocksLike {
  request<T>(name: string, options: { signal?: AbortSignal }, run: () => Promise<T>): Promise<T>;
}
interface Entry { startedAt: number; status: number; data: unknown }
/** Et kald, denne fane selv har i gang. `startedAt` er null, mens det venter på en anden fane. */
interface Running { oldest: number; startedAt: number | null; answer: Promise<ApiFetchResult> }

export interface ShareOptions {
  /** Navnet på svaret; skal være det samme i alle faner. */
  name: string;
  /** Så gammelt må et svar fra en anden fane højst være. */
  maxAgeMs: number;
  /** Tidspunkt (epoch ms), svaret mindst skal være hentet efter. */
  notBefore?: number;
  /** Falsk for et svar, der siger 200, men ikke er brugbart; det deles ikke. */
  usable?: (data: unknown) => boolean;
  /** Svaret er ens for alle og hentes uden login (de anonyme kontakter). */
  anonymous?: boolean;
}

export interface TabShareDeps {
  storage: () => StorageLike | null;
  locks: () => LocksLike | null;
  now?: () => number;
  lockWaitMs?: number;
  ownWaitMs?: number;
}

/** Kun til cache-nøglen; serveren kontrollerer selv login. null = ukendt, og så deles der ikke. */
export function viewerIdFromHeaders(headers: HeadersInit | undefined): string | null {
  const payload = new Headers(headers).get("Authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1].split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/"))) as { sub?: unknown };
    return typeof claims.sub === "string" && claims.sub ? claims.sub : null;
  } catch {
    // catch-ok: et ulæseligt token deler ikke svar.
    return null;
  }
}

export function createTabShare({ storage, locks, now = () => Date.now(), lockWaitMs, ownWaitMs = OWN_WAIT_MS }: TabShareDeps) {
  const waitMs = () => lockWaitMs
    ?? (globalThis.document?.visibilityState === "visible" ? LOCK_WAIT_ON_SCREEN_MS : LOCK_WAIT_MS);
  let generation = 0;
  const running = new Map<string, Running>();
  const keyFor = (viewerId: string, name: string) => `${PREFIX}${viewerId}:${name}`;

  const read = (key: string, oldest: number): ApiFetchResult | null => {
    try {
      const raw = storage()?.getItem(key);
      if (!raw) return null;
      const entry = JSON.parse(raw) as Entry;
      // Et tidspunkt i fremtiden betyder, at uret er stillet: hent igen.
      if (!(entry.startedAt >= oldest && entry.startedAt <= now())) return null;
      return { ok: true, status: entry.status, data: entry.data };
    } catch {
      // catch-ok: et ulæseligt svar er det samme som intet svar.
      return null;
    }
  };

  async function get(viewerId: string, share: ShareOptions, load: () => Promise<ApiFetchResult>): Promise<ApiFetchResult> {
    if (!locks() || !storage()) return load();
    const key = keyFor(viewerId, share.name);
    const oldest = Math.max(now() - share.maxAgeMs, share.notBefore ?? 0);
    const known = read(key, oldest);
    if (known) return known;

    // Ventetiden på låsen gælder andre faner. Fanens eget kald ventes der længere på, ellers blev det sendt to gange.
    const own = running.get(key);
    if (own && (own.startedAt === null || own.startedAt >= oldest)) {
      own.oldest = Math.max(own.oldest, oldest);
      const answer = await withinOwnWait(own.answer);
      if (answer) return answer;
      // Kaldet hænger. Den første, der opgiver, henter selv; de andre venter på det nye kald.
      if (running.get(key) === own) running.delete(key);
      return get(viewerId, { ...share, notBefore: oldest }, load);
    }
    const mine: Running = { oldest, startedAt: null, answer: Promise.resolve({ ok: false, status: 0, data: null }) };
    running.set(key, mine);
    const forget = () => { if (running.get(key) === mine) running.delete(key); };
    mine.answer = fetchOnce(key, share, load, mine, forget).finally(forget);
    return mine.answer;
  }

  /** Svaret (eller fejlen), hvis det kommer i tide, ellers null. */
  async function withinOwnWait(answer: Promise<ApiFetchResult>): Promise<ApiFetchResult | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ownWaitMs); });
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchOnce(
    key: string, share: ShareOptions, load: () => Promise<ApiFetchResult>, mine: Running, forget: () => void,
  ): Promise<ApiFetchResult> {
    const manager = locks();
    let started = false;
    const loadAndStore = async () => {
      started = true;
      const shared = read(key, mine.oldest);
      if (shared) { forget(); return shared; }
      const startedGeneration = generation;
      const startedAt = now();
      mine.startedAt = startedAt;
      const result = await load();
      // Et ældre svar, der kommer sent, må ikke erstatte et nyere fra en anden fane.
      const store = result.ok && result.data !== null && generation === startedGeneration
        && (share.usable?.(result.data) ?? true) && !read(key, startedAt + 1);
      if (store) {
        try {
          storage()?.setItem(key, JSON.stringify({ startedAt, status: result.status, data: result.data } satisfies Entry));
        } catch { /* catch-ok: fuldt eller spærret lager; de andre faner henter selv. */ }
      }
      return result;
    };

    if (!manager) return loadAndStore();
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(), waitMs());
    try {
      return await manager.request(key, { signal: waiting.signal }, () => {
        clearTimeout(timer);
        return loadAndStore();
      });
    } catch (error) {
      // Fejlede selve hentningen, er det kalderens fejl. Fik fanen aldrig låsen, henter den selv.
      if (started) throw error;
      return loadAndStore();
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    get,
    /** Glem ét svar, når spilleren selv har ændret det. */
    drop(viewerId: string, name: string) {
      running.delete(keyFor(viewerId, name));
      try { storage()?.removeItem(keyFor(viewerId, name)); } catch { /* catch-ok: intet lager, intet at glemme. */ }
    },
    /** Kontoskift: glem alt, også svar undervejs. */
    clear() {
      generation += 1;
      running.clear();
      try {
        const store = storage();
        if (!store) return;
        const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter((key) => key?.startsWith(PREFIX));
        for (const key of keys) store.removeItem(key as string);
      } catch { /* catch-ok: intet lager, intet at glemme. */ }
    },
  };
}

const tabShare = createTabShare({
  storage: () => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } },
  locks: () => (typeof navigator !== "undefined" && navigator.locks ? (navigator.locks as unknown as LocksLike) : null),
});
registerViewerCache(() => tabShare.clear());

/** apiFetch, hvor svaret deles med spillerens andre faner. Uden login hentes der som før. */
export function sharedApiFetch(url: string, options: RequestInit, share: ShareOptions, ctx: ApiFetchContext = {}): Promise<ApiFetchResult> {
  const viewerId = share.anonymous ? "anonymous" : viewerIdFromHeaders(options.headers);
  const load = () => apiFetch(url, options, ctx);
  return viewerId ? tabShare.get(viewerId, share, load) : load();
}

export function dropShared(headers: HeadersInit | undefined, name: string): void {
  const viewerId = viewerIdFromHeaders(headers);
  if (viewerId) tabShare.drop(viewerId, name);
}

/** Hvor gammelt et svar fra en anden fane må være. Lægges oven i den tid, fanen selv husker svaret. */
export const TAB_SHARE_MS = {
  presence: 45_000,
  achievements: 60_000,
  deadlineDay: 15_000,
  flags: 15_000,
  inbox: 15_000,
  forumUnread: 15_000,
  seenMarkers: 15_000,
};
