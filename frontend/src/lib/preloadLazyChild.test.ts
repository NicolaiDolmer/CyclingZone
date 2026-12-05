// #9181 (LCP): I18nReadyGate starter sidens chunk, mens teksterne hentes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { preloadLazyChild } from "./preloadLazyChild.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

test("preloadLazyChild kalder barnets preload, når barnet er en lazy side", () => {
  let calls = 0;
  const LazyPage = { preload: () => { calls += 1; } };
  preloadLazyChild({ type: LazyPage, props: {} });
  assert.equal(calls, 1);
});

test("preloadLazyChild gør intet for almindelige børn, tekst eller intet", () => {
  assert.doesNotThrow(() => preloadLazyChild({ type: "div", props: {} }));
  assert.doesNotThrow(() => preloadLazyChild({ type: () => null, props: {} }));
  assert.doesNotThrow(() => preloadLazyChild("tekst"));
  assert.doesNotThrow(() => preloadLazyChild(null));
  assert.doesNotThrow(() => preloadLazyChild(undefined));
});

test("ingen indlejrede ready-gates i App.jsx: flere namespaces gives som én liste", () => {
  const app = readFileSync(join(__dirname, "..", "App.jsx"), "utf8");
  assert.doesNotMatch(app, /<I18nReadyGate[^>]*>\s*<I18nReadyGate/);
  assert.match(app, /<I18nReadyGate ns=\{\["notifications", "backendMessages"\]\}><NotificationsPage \/><\/I18nReadyGate>/);
});
