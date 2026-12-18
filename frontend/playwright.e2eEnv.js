// Den ene kilde til e2e-buildets VITE_-værdier (#1342, #9089). Hovedsuitens
// webServer (playwright.config.js) og gengivelsesmålingens separate build
// (scripts/render-count.mjs) bruger begge denne funktion, så et build til
// målingen aldrig falder tilbage på frontend/.env og åbner en umocket
// forbindelse mod den rigtige Supabase. CI-workflowene sætter samme værdier i
// deres build-trin (playwright-smoke.yml, update-snapshots.yml).
export function e2eBuildEnv(port) {
  const origin = `http://127.0.0.1:${port}`;
  return {
    // #1342: eksponér window.__i18n i preview-build (import.meta.env.DEV er
    // false her) så core-smoke's sprog-skift-helper virker. Kun e2e, ikke prod.
    VITE_E2E: "1",
    VITE_API_URL: origin,
    VITE_SUPABASE_URL: "https://cycling-zone-e2e.supabase.co",
    VITE_SUPABASE_ANON_KEY: "e2e-anon-key",
    VITE_PUBLIC_APP_URL: origin,
  };
}
