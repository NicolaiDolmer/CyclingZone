// Gengivelsestælleren (#9089): samme e2e-server og mocks som hovedsuiten, men
// kun tests/perf, kun desktop-chromium, én worker og ingen retries, så tallene
// er sammenlignelige mellem to builds. Se tests/perf/render-count.spec.ts.
//
// Serveren genbruges aldrig (kontrol 18/12): en kørende e2e-server kan være
// bygget med en anden CZ_REACT_COMPILER, og så ville tallene høre til et andet
// build end det, resultatfilen siger. Kun *.spec.ts er målinger; tællerens
// egen prøve (renderCounter.test.ts) kører under `npm test`.
import base from "./playwright.config.js";

export default {
  ...base,
  testDir: "./tests/perf",
  testMatch: "**/*.spec.ts",
  webServer: { ...base.webServer, reuseExistingServer: false },
  outputDir: "./test-results/render-count",
  workers: 1,
  retries: 0,
  fullyParallel: false,
  reporter: [["list"]],
  projects: base.projects.filter((project) => project.name === "desktop-chromium"),
};
