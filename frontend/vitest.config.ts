// #9085 · Vitest til skærmdele: komponenter og hooks, der skal tegnes i en DOM.
//
// Grænsen (ejer 3/12, #9073):
//   node --test  ren logik (lib, styles, modeller). Uændret: `npm test`.
//   Vitest       det, der kræver en DOM: tegning, fokus, tastatur, klik, netværk.
//   Playwright   hele sider i en rigtig browser (layout, CSS, billeder).
//
// Prøverne ligger i tests/ui/ og hedder *.vitest.tsx (eller .vitest.ts for en
// hook uden JSX). Endelsen er bevidst IKKE .test.ts: `node --test` finder selv
// alle *.test.ts i frontend/, og en Vitest-fil dér ville fejle i `npm test`.
//
// Egen config i stedet for appens vite.config.js: den bærer Sentry-upload,
// prerender, release-metadata og SSR, som prøverne ikke skal have (samme greb
// som .storybook/vite.config.ts). JSX oversættes af Vites indbyggede oxc.
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Ingen .env-filer læses: en udviklers .env peger på den rigtige database,
  // og prøverne må aldrig se den. Adresserne herunder findes ikke.
  envDir: false,
  test: {
    name: "ui",
    environment: "jsdom",
    include: ["tests/ui/**/*.vitest.{ts,tsx}"],
    setupFiles: ["tests/ui/setup.ts"],
    env: {
      VITE_API_URL: "https://api.cz.test",
      VITE_SUPABASE_URL: "https://db.cz.test",
      VITE_SUPABASE_ANON_KEY: "test-anon-key",
    },
    // Plads til flere ventetider efter hinanden (asyncUtilTimeout i setup.ts).
    testTimeout: 20_000,
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
  },
});
