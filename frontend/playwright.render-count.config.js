// Gengivelsestælleren (#9089): samme e2e-server og mocks som hovedsuiten, men
// kun tests/perf, kun desktop-chromium, én worker og ingen retries, så tallene
// er sammenlignelige mellem to builds. Se tests/perf/render-count.spec.ts.
//
// Serveren genbruges aldrig, og bygget laves altid frisk (kontrol 18/12): en
// kørende server eller et gammelt dist kan være bygget med en anden
// CZ_REACT_COMPILER. Målingen tjekker desuden bygget tilstand i
// dist/react-compiler-mode.txt (vite-plugins/react-compiler.js). Kun *.spec.ts er målinger; tællerens
// egen prøve (renderCounter.test.ts) kører under `npm test`.
import base from "./playwright.config.js";

export default {
  ...base,
  testDir: "./tests/perf",
  testMatch: "**/*.spec.ts",
  webServer: {
    ...base.webServer,
    // Altid et frisk build med den aktuelle CZ_REACT_COMPILER, også i CI, hvor
    // hovedsuitens kommando kun starter et eksisterende dist.
    command: `npm run build && npm run preview:e2e -- --host 127.0.0.1 --port ${new URL(base.webServer.url).port}`,
    reuseExistingServer: false,
  },
  outputDir: "./test-results/render-count",
  workers: 1,
  retries: 0,
  fullyParallel: false,
  reporter: [["list"]],
  projects: base.projects.filter((project) => project.name === "desktop-chromium"),
};
