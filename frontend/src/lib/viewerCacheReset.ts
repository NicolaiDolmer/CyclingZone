import { supabase } from "./supabase.ts";
import { createViewerCacheRegistry } from "./viewerCaches.ts";
import { sharedRequestCache } from "./sharedRequestCache.js";
import { resetMentionableManagersCache } from "../hooks/useMentionableManagers.js";

// #6494 trin 1: appens ene register over konto-bundne modul-caches (se viewerCaches.ts).
// Installeres fra main.jsx (kun browseren; prerenderen har ingen konto og ingen lytter).
// En ny modul-cache med konto-bundne svar melder sig ind med registerViewerCache(clear).

const registry = createViewerCacheRegistry((error) => {
  console.warn("[viewer-caches] a cache failed to clear", error);
});

// sharedRequestCache holder holdbundne TTL-kopier (scout-slots, egne transferlister). Før blev
// den kun tømt ved SIGNED_OUT (App.jsx); et login som en anden konto uden logud beholdt dem.
registry.register(() => sharedRequestCache.clear());
// Listen over @-nævnbare managere hentes med kontoens token; den tømmes så den næste konto
// henter sin egen.
registry.register(resetMentionableManagersCache);

export const registerViewerCache = registry.register;

export function installViewerCacheReset(): void {
  if (typeof window === "undefined") return;
  registry.install(supabase.auth);
}
