// Tests for scripts/lint-swallowed-catches.mjs (#2395 del 2).
// Verificerer detektions-logikken: hvad tæller som en "svaltet" catch, og at de
// tre escape-hatches (captureException / throw / '// best-effort'-markør) virker,
// samt at strenge/kommentarer der indeholder ordet "catch" ikke giver false positives.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findSwallowedCatches } from "./lint-swallowed-catches.mjs";

test("tom catch flages som svaltet", () => {
  const src = `function f(){ try { g(); } catch (e) {} }`;
  assert.equal(findSwallowedCatches(src).length, 1);
});

test("console-only catch flages som svaltet", () => {
  const src = `function f(){ try { g(); } catch (e) { console.error(e); } }`;
  assert.equal(findSwallowedCatches(src).length, 1);
});

test("captureException i catch → ikke svaltet", () => {
  const src = `function f(){ try { g(); } catch (e) { captureException(e, { tags: { lib: "x" } }); } }`;
  assert.equal(findSwallowedCatches(src).length, 0);
});

test("sentryCapture i catch → ikke svaltet", () => {
  const src = `function f(){ try { g(); } catch (e) { sentryCapture(e); } }`;
  assert.equal(findSwallowedCatches(src).length, 0);
});

test("throw (rethrow) i catch → ikke svaltet", () => {
  const src = `function f(){ try { g(); } catch (e) { throw e; } }`;
  assert.equal(findSwallowedCatches(src).length, 0);
});

test("'// best-effort'-markør → ikke svaltet", () => {
  const src = `function f(){ try { g(); } catch (e) { /* best-effort: fire-and-forget */ } }`;
  assert.equal(findSwallowedCatches(src).length, 0);
});

test("'swallow-ok'-markør → ikke svaltet", () => {
  const src = `function f(){ try { g(); } catch (e) { console.log(e); } /* swallow-ok */ }`;
  // Markøren skal ligge inden for catch-spanet; her ligger den udenfor → stadig svaltet.
  assert.equal(findSwallowedCatches(src).length, 1);
});

test("markør INDE i catch-kroppen → ikke svaltet", () => {
  const src = `function f(){ try { g(); } catch (e) { // swallow-ok: bevidst\n } }`;
  assert.equal(findSwallowedCatches(src).length, 0);
});

test("ordet 'catch' i en streng giver ikke false positive", () => {
  const src = `const s = "please catch { this }"; function f(){ return s; }`;
  assert.equal(findSwallowedCatches(src).length, 0);
});

test("ordet 'catch' i en kommentar giver ikke false positive", () => {
  const src = `// husk at catch { her } skal håndteres\nfunction f(){ return 1; }`;
  assert.equal(findSwallowedCatches(src).length, 0);
});

test("object-literal-tuborg i catch-kroppen forvirrer ikke brace-matching", () => {
  const src = `function f(){ try { g(); } catch (e) { const o = { a: { b: 1 } }; log(o); } }`;
  // Ingen capture/throw/markør → svaltet (1), og brace-matchen skal stoppe korrekt.
  assert.equal(findSwallowedCatches(src).length, 1);
});

test("flere catches i samme fil tælles hver for sig", () => {
  const src = `
    function a(){ try { g(); } catch (e) {} }
    function b(){ try { g(); } catch (e) { captureException(e); } }
    function c(){ try { g(); } catch (e) { console.log(e); } }
  `;
  assert.equal(findSwallowedCatches(src).length, 2); // a + c svaltet, b håndteret
});

test("CI-kontrollen afviser nye tavse 500-svar i JS og TS uafhængigt af kvoten", (t) => {
  const temp = mkdtempDisposableSync(join(tmpdir(), "cyclingzone-catch-test-"));
  t.after(() => temp.remove());
  const root = temp.path;
  const routeDir = join(root, "backend", "routes");
  mkdirSync(routeDir, { recursive: true });
  mkdirSync(join(root, "scripts", "lib"), { recursive: true });
  const guard = join(root, "scripts", "lint-swallowed-catches.mjs");
  copyFileSync(new URL("./lint-swallowed-catches.mjs", import.meta.url), guard);
  copyFileSync(new URL("./lib/js-source-scan.mjs", import.meta.url), join(root, "scripts", "lib", "js-source-scan.mjs"));

  writeFileSync(join(routeDir, "api.js"), `
    try { work(); } catch (error) {
      if (recover) { captureApiRouteError(error, req); return res.sendStatus(409); }
      return res.status(500).json({ error: "failed" });
    }
    try { work(); } catch (error) {
      const failure = tacticsSaveFailure7864(error, captureException);
      return res.status(failure.status).json(failure.body);
    }
    try { work(); } catch (error) {
      const status = error.status || 500;
      if (status === 500) captureApiRouteError(error, req);
      return res.status(status).end();
    }
  `);
  writeFileSync(join(routeDir, "new.ts"), `
    try { work(); } catch (error: unknown) {
      // best-effort: this marker alone must not exempt a 500 response.
      const status = 500 as const;
      nestedWork().catch((other) => captureApiRouteError(other, req));
      return res.status(status).end();
    }
    try { work(); } catch (error: unknown) {
      return sendFailure(res, error);
    }
    try { work(); } catch (error: unknown) {
      // route-500-ok: the shared responder reports the exception itself.
      return sendReportedFailure(res, error);
    }
    work().catch(() => res.sendStatus(500));
    try { work(); } catch (error) {
      if (refused) return res.status(error.code === "invalid" ? 400 : 409).end();
      captureApiRouteError(error, req);
      return res.status(500).end();
    }
    try { work(); } catch (error) {
      return res.status(error.code === "invalid" ? 400 : 500).end();
    }
  `);

  const result = spawnSync(process.execPath, [guard], { encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.deepEqual(result.stderr.match(/backend\/routes\/(?:api\.js|new\.ts):\d+/g), [
    "backend/routes/api.js:4", "backend/routes/new.ts:6", "backend/routes/new.ts:9", "backend/routes/new.ts:15",
    "backend/routes/new.ts:22",
  ]);
});
