// Gengivelsesmålingens build skal bruge præcis hovedsuitens e2e-værdier
// (kontrol 4, 18/12): ellers arver bygget frontend/.env, og Mit hold kan åbne en
// umocket forbindelse mod den rigtige Supabase.
import assert from "node:assert/strict";
import test from "node:test";
import { e2eBuildEnv } from "../playwright.e2eEnv.js";
import { renderCountBuildEnv } from "./render-count.mjs";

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

test("hovedsuiten og målingen starter serveren med de samme e2e-værdier", async () => {
  // Workers genindlæser configen uden no-diff-gaten; samme gren her.
  process.env.TEST_WORKER_INDEX ??= "0";
  const { default: main } = await import("../playwright.config.js");
  const { default: renderCount } = await import("../playwright.render-count.config.js");
  const port = new URL(main.webServer.url).port;
  assert.deepEqual(main.webServer.env, e2eBuildEnv(port));
  assert.deepEqual(renderCount.webServer.env, e2eBuildEnv(port));
  assert.equal(new URL(renderCount.webServer.url).port, port);
});
