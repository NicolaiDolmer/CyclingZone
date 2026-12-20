import { createViewerTracker } from "./viewerChange.ts";

// #6494 trin 1: ét sted der tømmer alle konto-bundne caches, når kontoen reelt skifter.
//
// Før lyttede hver modul-cache selv (eller slet ikke): sharedRequestCache blev kun tømt ved
// SIGNED_OUT, så et login som en anden konto uden logud imellem (magisk link, nulstil
// adgangskode, ny fane der logger ind) beholdt den forrige kontos TTL-kopier. Nu melder en
// cache sig ind med `registerViewerCache`, og registret tømmer dem alle, når bruger-id'et
// skifter (login, logud eller en anden bruger; ikke faneskift eller token-refresh, se
// viewerChange.ts). Query-cachen for de flyttede sider ryddes af sin egen runtime
// (queryRuntime.ts) ud fra samme bruger-id.

//
// Registret holder selv styr på, hvilken konto cachen er fyldt for (`observe`). UserProfileProvider
// melder bruger-id'et ind synkront ved hver auth-hændelse og ved getSession, så et kontoskift ikke
// kan blive overset af en lytter, der er installeret for sent (#9537-kontrol 18/12).

export interface ViewerCacheRegistry {
  register(clear: () => void): () => void;
  clearAll(): void;
  /** Meld den aktuelle viewer ind. Første melding er udgangspunktet; et andet id tømmer alt. */
  observe(viewerId: string | null | undefined): void;
  size(): number;
}

export function createViewerCacheRegistry(onError: (error: unknown) => void = () => {}): ViewerCacheRegistry {
  const clearers = new Set<() => void>();
  const changed = createViewerTracker();
  const clearAll = () => {
    for (const clear of clearers) {
      // Én cache der fejler må ikke efterlade de andre fyldte med den forrige kontos data.
      try { clear(); } catch (error) { onError(error); }
    }
  };
  return {
    register(clear) {
      clearers.add(clear);
      return () => { clearers.delete(clear); };
    },
    clearAll,
    observe(viewerId) {
      if (changed({ user: { id: viewerId ?? null } })) clearAll();
    },
    size: () => clearers.size,
  };
}
