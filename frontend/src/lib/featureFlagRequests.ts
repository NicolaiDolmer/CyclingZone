import { sharedApiFetch, TAB_SHARE_MS } from "./tabShare.ts"; // #9369: faner deler svaret

type PlayerFlags = Record<string, boolean>;

type Headers = Record<string, string>;

let generation = 0;
let roleChangedAt = 0;

/**
 * @param roleChanged #9369: spillerens rolle er ændret, så et svar, en anden fane hentede før, gælder
 *   heller ikke. Et kontoskift behøver det ikke: svarene ligger pr. konto, og hver sideindlæsning melder et.
 */
export function invalidatePlayerReads(roleChanged = false) {
  generation += 1;
  if (roleChanged) roleChangedAt = Date.now();
}

function authorizationScope(authorization: string): string {
  // This only identifies the cache. The server independently verifies the bearer.
  const token = authorization.match(/^Bearer ([^ ]+)$/i)?.[1];
  const payload = token?.split(".")[1];
  if (!payload) return authorization;
  try {
    const base64 = payload.replaceAll("-", "+").replaceAll("_", "/");
    const claims = JSON.parse(atob(base64)) as { iss?: string; sub?: string; session_id?: string; role?: string };
    if (claims.iss && claims.sub && claims.session_id) {
      return JSON.stringify([claims.iss, claims.sub, claims.session_id, claims.role]);
    }
  } catch {
    // catch-ok: malformed or opaque credentials stay isolated by exact bearer.
    return authorization;
  }
  return authorization;
}

// Review 28/11: a successful read is reused for at most this long, so an owner flipping a flag
// (or making a user beta) reaches open tabs within a minute, without a reload.
export const SESSION_READ_TTL_MS = 60_000;

export function sessionRead<T>(read: (headers: Headers) => Promise<T | null>, now: () => number = () => Date.now()) {
  let entries = new Map<string, Promise<T | null>>();
  const startedAt = new Map<string, number>();
  // #9504: det seneste svar, der er kommet, for det login, der laeste sidst. peek() giver det uden at vente.
  let settled: { authorization: string; value: T; generation: number; startedAt: number } | null = null;
  let entriesGeneration = -1;
  let previousAuthorization = "";
  const readNow = (headers: Headers): Promise<T | null> => {
    const authorization = authorizationScope(headers.Authorization ?? headers.authorization ?? "");
    if (authorization && authorization !== previousAuthorization) {
      if (previousAuthorization) entries.delete(previousAuthorization);
      previousAuthorization = authorization;
    }
    if (entriesGeneration !== generation) {
      entries = new Map();
      entriesGeneration = generation;
    }
    const cache = entries;
    const existing = cache.get(authorization);
    const age = now() - (startedAt.get(authorization) ?? -Infinity);
    if (existing && age < SESSION_READ_TTL_MS) return existing;
    const started = now();
    startedAt.set(authorization, started);

    // catch-ok: a failed network read is unknown and is removed from the cache.
    const request = read(headers).catch(() => null).then((result) => {
      if (result === null && cache.get(authorization) === request) cache.delete(authorization);
      // A role or account switch can leave a request for the old viewer in flight.
      const current = cache === entries && entriesGeneration === generation ? result : null;
      // Kun et svar til den spiller, der laeste sidst: et svar uden login eller fra et tidligere login maa hverken
      // styre hans side eller goere hans eget svar ukendt. Layout laeser ogsaa uden login, og det svar kommer tit sidst.
      if (current !== null && authorization && authorization === previousAuthorization) settled = { authorization, value: current, generation, startedAt: started };
      return current;
    });
    cache.set(authorization, request);
    return request;
  };
  /**
   * Svaret uden at vente: kun det seneste viewers svar, inden for samme TTL og generation som laesningen selv.
   * null = ukendt (kalderen opfoerer sig som foer svaret kom). En laengere `maxAge` giver ogsaa et aeldre svar; det
   * maa kun bruges, mens det nye svar hentes, eller naar det ikke kunne hentes, og kun hvis alle sider, der kan sende
   * spilleren til hinanden, bruger det ens (#8419).
   */
  const peek = (maxAge = SESSION_READ_TTL_MS): T | null => {
    if (!settled || settled.generation !== generation || settled.authorization !== previousAuthorization) return null;
    // Alderen er svarets egen. Regnet fra den sidst startede laesning saa et gammelt svar nyt ud, naar en senere
    // laesning fejlede, og saa sendte de to planlaegningssider spilleren frem og tilbage uden stop.
    return now() - settled.startedAt < maxAge ? settled.value : null;
  };
  return Object.assign(readNow, { peek });
}

async function requestFlags(headers: Record<string, string>): Promise<PlayerFlags | null> {
  try {
    // Uden login er svaret ens for alle og har sin egen nøgle.
    const anonymous = !(headers.Authorization ?? headers.authorization);
    const response = await sharedApiFetch("/api/feature-flags", { headers }, {
      name: "feature-flags", maxAgeMs: TAB_SHARE_MS.flags, notBefore: anonymous ? 0 : roleChangedAt, anonymous,
      usable: (data) => (data as { degraded?: boolean } | null)?.degraded !== true,
    });
    const body = response.data as { flags?: PlayerFlags; degraded?: boolean } | null;
    if (!response.ok || !body?.flags || body.degraded === true) return null;
    if (typeof body.flags !== "object" || Array.isArray(body.flags)) return null;
    return body.flags;
  } catch {
    // catch-ok: flag readers handle unknown values by failing closed.
    return null;
  }
}

/** Share in-flight work and successful reads inside the current authorization scope. */
export const readPlayerFeatureFlags = sessionRead(requestFlags);

export const readAcademyMenuVisibility = sessionRead(async (headers) => {
  const response = await sharedApiFetch("/api/academy/visibility", { headers }, {
    name: "academy-visibility", maxAgeMs: TAB_SHARE_MS.flags, notBefore: roleChangedAt,
  }, { source: "academy-visibility" });
  const body = response.data as { visible?: boolean } | null;
  return response.status === 200 && typeof body?.visible === "boolean" ? body.visible : null;
});
