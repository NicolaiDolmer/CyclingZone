// Gengivelsestælleren (#9089): samme e2e-server og mocks som hovedsuiten, men
// kun tests/perf, kun desktop-chromium, én worker og ingen retries, så tallene
// er sammenlignelige mellem to builds. Se tests/perf/render-count.spec.ts.
import base from "./playwright.config.js";

export default {
  ...base,
  testDir: "./tests/perf",
  outputDir: "./test-results/render-count",
  workers: 1,
  retries: 0,
  fullyParallel: false,
  reporter: [["list"]],
  projects: base.projects.filter((project) => project.name === "desktop-chromium"),
};
