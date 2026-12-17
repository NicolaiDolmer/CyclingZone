import { onViewerChange, type ViewerAuthLike } from "./viewerChange.ts";

// #6494 trin 1: ét sted der tømmer alle konto-bundne caches, når kontoen reelt skifter.
//
// Før lyttede hver modul-cache selv (eller slet ikke): sharedRequestCache blev kun tømt ved
// SIGNED_OUT, så et login som en anden konto uden logud imellem (magisk link, nulstil
// adgangskode, ny fane der logger ind) beholdt den forrige kontos TTL-kopier. Nu melder en
// cache sig ind med `registerViewerCache`, og registret tømmer dem alle, når bruger-id'et
// skifter (login, logud eller en anden bruger; ikke faneskift eller token-refresh, se
// viewerChange.ts). Query-cachen for de flyttede sider ryddes af sin egen runtime
// (queryRuntime.ts) ud fra samme bruger-id.

export interface ViewerCacheRegistry {
  register(clear: () => void): () => void;
  clearAll(): void;
  install(auth: ViewerAuthLike): void;
  size(): number;
}

export function createViewerCacheRegistry(onError: (error: unknown) => void = () => {}): ViewerCacheRegistry {
  const clearers = new Set<() => void>();
  let installed = false;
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
    install(auth) {
      if (installed) return;
      installed = true;
      onViewerChange(auth, clearAll);
    },
    size: () => clearers.size,
  };
}
