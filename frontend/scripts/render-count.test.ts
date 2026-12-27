// Gengivelsesmålingens build skal bruge præcis hovedsuitens e2e-miljø
// (kontrol 4 og 5, 18/12): ellers arver bygget frontend/.env, release-lageret
// eller Sentry-credentials fra shell'en og kan røre prod. Den dokumenterede
// kommando må heller ikke afvises af spærren mod fuld e2e uden frontend-diff.
import assert from "node:assert/strict";
import test from "node:test";
import type { PlaywrightTestConfig } from "@playwright/test";
import { e2eBuildEnv } from "../playwright.e2eEnv.ts";
import { renderCountBuildEnv } from "./render-count.ts";
import { resolveStoreConfig } from "../../scripts/lib/releaseAssetsStore.mjs";
import { uploadDecision } from "../../scripts/upload-release-assets.mjs";
import { sentryUploadEnabled } from "../vite-plugins/sentry-upload.ts";
import { decide } from "../playwright.noDiffGate.ts";

// Et udviklermiljø med rigtige prod-værdier arvet fra shell eller .env.
const PROD_LIKE = Object.freeze({
  PATH: "/usr/bin",
  CZ_RELEASE_ASSETS_SUPABASE_URL: "https://rigtigt-projekt.supabase.co",
  SUPABASE_URL: "https://rigtigt-projekt.supabase.co",
  SUPABASE_SECRET_KEY: "rigtig-hemmelig-noegle",
  SUPABASE_SERVICE_ROLE_KEY: "rigtig-servicenoegle",
  CZ_RELEASE_ASSETS_UPLOAD: "1",
  SENTRY_AUTH_TOKEN: "rigtigt-token",
  SENTRY_ORG: "cycling-zone",
  SENTRY_PROJECT: "frontend",
});

test("målebygget overskriver arvede VITE_-værdier med e2e-værdierne", () => {
  const inherited = {
    PATH: "/usr/bin",
    CZ_REACT_COMPILER: "off",
    VITE_SUPABASE_URL: "https://rigtigt-projekt.supabase.co",
    VITE_SUPABASE_ANON_KEY: "rigtig-noegle",
    VITE_API_URL: "https://api.example.org",
  };
  const env = renderCountBuildEnv(inherited, 4567);
  for (const [key, value] of Object.entries(e2eBuildEnv(4567))) {
    assert.equal(env[key], value, key);
  }
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.CZ_REACT_COMPILER, "off");
});

function singleServer(config: PlaywrightTestConfig) {
  const server = config.webServer;
  assert.ok(server && !Array.isArray(server), "præcis én webServer");
  return server;
}

test("hovedsuiten og målingen starter serveren med de samme e2e-værdier", async () => {
  // Workers genindlæser configen uden no-diff-gaten; samme gren her.
  process.env.TEST_WORKER_INDEX ??= "0";
  const { default: main } = await import("../playwright.config.js");
  const { default: renderCount } = await import("../playwright.render-count.config.ts");
  const mainServer = singleServer(main);
  const renderServer = singleServer(renderCount);
  const port = new URL(mainServer.url ?? "").port;
  assert.deepEqual(mainServer.env, e2eBuildEnv(port));
  assert.deepEqual(renderServer.env, e2eBuildEnv(port));
  assert.equal(new URL(renderServer.url ?? "").port, port);
});

test("målebygget slår release-lageret fra, også med arvede prod-værdier", () => {
  assert.equal(resolveStoreConfig(PROD_LIKE).kind, "supabase");
  const env = renderCountBuildEnv(PROD_LIKE, 4567);
  assert.equal(resolveStoreConfig(env).kind, "none");
  assert.equal(uploadDecision(resolveStoreConfig(env), env).upload, false);
  // Et lokalt lager vinder over DISABLE i resolveStoreConfig, så det tømmes også.
  const withLocal = renderCountBuildEnv({ ...PROD_LIKE, CZ_RELEASE_ASSETS_LOCAL_DIR: "/tmp/lager" }, 4567);
  assert.equal(resolveStoreConfig(withLocal).kind, "none");
});

test("målebygget uploader aldrig til Sentry, også med arvede credentials", () => {
  assert.equal(sentryUploadEnabled(PROD_LIKE), true);
  assert.equal(sentryUploadEnabled(renderCountBuildEnv(PROD_LIKE, 4567)), false);
  // Og et e2e-build afvises, selv hvis credentials når frem ad en anden vej.
  assert.equal(sentryUploadEnabled({ ...PROD_LIKE, VITE_E2E: "1" }), false);
});

test("den dokumenterede kommando afvises ikke af spærren på en ren main", () => {
  const argv = ["node", "cli.js", "test", "-c", "playwright.render-count.config.ts", "--repeat-each", "3"];
  assert.equal(decide({ env: { PATH: "/usr/bin" }, argv, changedFiles: [] }).block, true);
  assert.equal(decide({ env: renderCountBuildEnv({ PATH: "/usr/bin" }, 4567), argv, changedFiles: [] }).block, false);
});
