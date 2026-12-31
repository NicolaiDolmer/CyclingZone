// Den ene kilde til e2e-buildets miljø (#1342, #9089). Hovedsuitens webServer
// (playwright.config.js) og gengivelsesmålingens separate build
// (scripts/render-count.ts) bruger begge denne funktion. CI-workflowene sætter
// samme VITE_-værdier i deres build-trin (playwright-smoke.yml,
// update-snapshots.yml).
//
// Et testbuild må aldrig røre prod (kontrol 4 og 5, 18/12), heller ikke når
// shell'en eller frontend/.env har arvet rigtige værdier:
// - VITE_-værdierne peger på e2e-mocks, ikke den rigtige Supabase.
// - Release-lageret er slået fra og tømt (scripts/lib/releaseAssetsStore.mjs),
//   så `npm run build` hverken henter fra eller uploader til prod-bucketen.
// - Sentry-credentials er tømt; vite-plugins/sentry-upload.ts afviser desuden
//   upload, når VITE_E2E=1.
export const E2E_CLEARED_ENV = Object.freeze([
  "CZ_RELEASE_ASSETS_LOCAL_DIR",
  "CZ_RELEASE_ASSETS_UPLOAD",
  "CZ_RELEASE_ASSETS_SUPABASE_URL",
  "SUPABASE_URL",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_SERVICE_KEY",
  "SENTRY_AUTH_TOKEN",
  "SENTRY_ORG",
  "SENTRY_PROJECT",
]);

export function e2eBuildEnv(port: number | string): Record<string, string> {
  const origin = `http://127.0.0.1:${port}`;
  return {
    ...Object.fromEntries(E2E_CLEARED_ENV.map((key) => [key, ""])),
    CZ_RELEASE_ASSETS_DISABLE: "1",
    // #1342: eksponér window.__i18n i preview-build (import.meta.env.DEV er
    // false her) så core-smoke's sprog-skift-helper virker. Kun e2e, ikke prod.
    VITE_E2E: "1",
    VITE_API_URL: origin,
    VITE_SUPABASE_URL: "https://cycling-zone-e2e.supabase.co",
    VITE_SUPABASE_ANON_KEY: "e2e-anon-key",
    VITE_PUBLIC_APP_URL: origin,
  };
}
