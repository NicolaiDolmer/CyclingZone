// Tælleren for komponentarbejde (#9089): samme e2e-server og mocks som hovedsuiten, men
// kun tests/perf, kun desktop-chromium, én worker og ingen retries, så tallene
// er sammenlignelige mellem to builds. Se tests/perf/render-count.spec.ts.
//
// Bygget er et separat trin før Playwright (scripts/render-count.ts, kontrol
// 18/12): webServer-kommandoen er kun preview-starten fra hovedsuitens CI-gren,
// én dræbelig proces, så Windows ikke efterlader forældreløse preview-processer
// (#1342). Serveren genbruges aldrig, og specen afviser målingen, hvis
// dist/react-compiler-mode.txt ikke passer til CZ_REACT_COMPILER. Kun *.spec.ts
// er målinger; tællerens egen prøve (renderCounter.test.ts) kører under `npm test`.
import type { PlaywrightTestConfig } from "@playwright/test";
import base from "./playwright.config.js";

// Hovedsuiten har præcis én webServer; målingen bygger videre på den.
const server = base.webServer;
if (!server || Array.isArray(server)) throw new Error("playwright.config.js skal have præcis én webServer");

const config: PlaywrightTestConfig = {
  ...base,
  testDir: "./tests/perf",
  testMatch: "**/*.spec.ts",
  webServer: {
    ...server,
    command: `npm run preview:e2e -- --host 127.0.0.1 --port ${new URL(server.url ?? "").port}`,
    reuseExistingServer: false,
  },
  outputDir: "./test-results/render-count",
  workers: 1,
  retries: 0,
  fullyParallel: false,
  reporter: [["list"]],
  projects: (base.projects ?? []).filter((project) => project.name === "desktop-chromium"),
};

export default config;
