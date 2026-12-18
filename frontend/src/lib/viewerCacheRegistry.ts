import { createViewerCacheRegistry } from "./viewerCaches.ts";

// #6494: appens ene register over konto-bundne modul-caches. Bevidst uden supabase-import, så
// en cache (også i en ren node-prøve) kan melde sig ind uden at trække klienten med:
//   registerViewerCache(() => myCache.clear());
// UserProfileProvider melder viewerens bruger-id ind (viewerCaches.observe) ved hver auth-hændelse.

export const viewerCaches = createViewerCacheRegistry((error) => {
  console.warn("[viewer-caches] a cache failed to clear", error);
});

export const registerViewerCache = viewerCaches.register;
