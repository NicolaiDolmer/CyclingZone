import { supabase } from "./supabase.ts";
import { viewerCaches } from "./viewerCacheRegistry.ts";

// #6494 trin 1: installerer lytteren, der tømmer alle konto-bundne modul-caches, når
// bruger-id'et reelt skifter (se viewerCaches.ts). Caches melder sig selv ind via
// registerViewerCache (viewerCacheRegistry.ts): sharedRequestCache, @-nævnbare managere,
// logEvents identitet og rytterkortets caches. Hentes dovent fra UserProfileProvider
// (kun browseren; prerenderen har ingen konto og ingen lytter).

export function installViewerCacheReset(): void {
  if (typeof window === "undefined") return;
  viewerCaches.install(supabase.auth);
}
