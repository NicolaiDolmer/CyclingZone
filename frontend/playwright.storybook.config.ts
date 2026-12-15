import { defineConfig, devices } from "@playwright/test";
import { resolveRuntimePort } from "./playwright.ports.js";

const port = process.env.STORYBOOK_PORT
  ? resolveRuntimePort(import.meta.dirname, { PW_PORT: process.env.STORYBOOK_PORT })
  : 12000 + resolveRuntimePort(import.meta.dirname, {});
const baseURL = `http://127.0.0.1:${port}`;
const phone = { width: 390, height: 844 };
const launchOptions = { args: ["--font-render-hinting=none"] };

export default defineConfig({
  testDir: "./tests/storybook",
  outputDir: "./test-results/storybook",
  snapshotPathTemplate: "{testDir}/snapshots/{projectName}/{arg}{ext}",
  workers: 2,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"], ["html", { outputFolder: "playwright-report/storybook", open: "never" }]],
  expect: { toHaveScreenshot: { animations: "disabled", scale: "css", maxDiffPixelRatio: 0.001 } },
  use: { baseURL, locale: "en-GB", timezoneId: "Europe/Copenhagen", reducedMotion: "reduce" },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, launchOptions } },
    { name: "mobile-chromium", use: { ...devices["Pixel 5"], viewport: phone, launchOptions } },
    { name: "mobile-webkit", use: { ...devices["iPhone 13"], viewport: phone } },
  ],
  webServer: {
    command: `npm exec -- vite preview --config .storybook/vite.config.ts --outDir storybook-static --host 127.0.0.1 --port ${port} --strictPort`,
    url: `${baseURL}/index.json`,
    reuseExistingServer: false,
  },
});
