import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// #1347 — initial session-restore må ALDRIG strande appen på en evig spinner.
// App.jsx render <LoadingScreen /> så længe `session === undefined`. Tidligere
// håndterede koden kun den resolved getSession()-path; ved rejection
// (offline/network-fejl eller malformed/udløbet gemt session) forblev session
// undefined og loaderen hang for evigt. Disse tests holder catch-handleren ærlig
// (samme source-assertion-mønster som resten af page-test-suiten — ingen jsdom).

const __dirname = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(join(__dirname, "App.jsx"), "utf8");

test("App's initial getSession() har en .catch() (#1347)", () => {
  assert.match(
    appSource,
    /supabase\.auth\.getSession\(\)[\s\S]*?\.catch\(/,
    "getSession() mangler en .catch() — en rejection (offline/malformed session) efterlader session === undefined og loaderen hænger for evigt",
  );
});

test("catch-handleren sætter en terminal (ikke-undefined) session-state (#1347)", () => {
  // Loaderen vises mens session === undefined. catch SKAL sætte session til en
  // terminal værdi (null = unauthenticated) så <LoadingScreen /> forsvinder.
  const catchBlock = appSource.match(
    /supabase\.auth\.getSession\(\)\.then\([\s\S]*?\}\)\.catch\(\([^)]*\)\s*=>\s*\{([\s\S]*?)\}\);/,
  );
  assert.ok(catchBlock, "kunne ikke finde catch-blokken på getSession()");
  assert.match(
    catchBlock[1],
    /setSession\(null\)/,
    "catch-blokken skal setSession(null) så appen lander i en terminal unauthenticated-state i stedet for en uendelig spinner",
  );
});

test("loader-gaten er session === undefined → LoadingScreen (#1347)", () => {
  // Sikrer at terminal-staten (null) faktisk slipper forbi loader-gaten.
  // Gaten bor nu i ProtectedRoute (ikke længere globalt i App): de offentlige
  // ruter renderer straks — forudsætning for at den prerendrede landing kan
  // hydreres rent — mens beskyttede ruter venter på session. #1347-garantien er
  // bevaret: setSession(null) → ProtectedRoute ser !session → Navigate til /login,
  // så spinneren afsluttes i stedet for at hænge. Regexen matcher både blok- og
  // enkelt-linje-formen af gaten.
  assert.match(
    appSource,
    /if\s*\(\s*session\s*===\s*undefined\s*\)\s*\{?\s*return\s*<LoadingScreen\s*\/>/,
    "loader-gaten skal være session === undefined; ellers ville setSession(null) ikke afslutte spinneren",
  );
});


test("Layout gets the restored account on its first protected render", () => {
  // #6494: the public layout route also carries a viewer key, so it remounts on an account switch.
  const layoutRoutes = [...appSource.matchAll(/<Layout\s+(?:key=\{session\?\.user\?\.id \?\? "guest"\}\s+)?viewerId=\{session\?\.user\?\.id\}\s*\/>/g)];
  assert.equal(layoutRoutes.length, 2, "the protected and public layout routes must both receive the current session's account");
});

test("#6494 both manager-shell and public layout are keyed on the viewer's user id", () => {
  assert.match(appSource, /<ManagerShell key=\{session\?\.user\?\.id \?\? "anon"\} session=\{session\} \/>/);
  assert.match(appSource, /<Layout key=\{session\?\.user\?\.id \?\? "guest"\} viewerId=\{session\?\.user\?\.id\} \/>/);
});

test("#9537 the auth listener clears the account caches before session_started is sent", () => {
  const listener = appSource.slice(appSource.indexOf("supabase.auth.onAuthStateChange((event, session) =>"));
  const observeAt = listener.indexOf("viewerCaches.observe(session?.user?.id ?? null)");
  const startAt = listener.indexOf("logSessionStart(session?.user?.id)");
  assert.ok(observeAt > 0 && startAt > observeAt, "observe must run before logSessionStart, with the event's own account");
});

test("#9537 every session_started carries the session's own account (dedup per account and session)", () => {
  assert.doesNotMatch(appSource, /logSessionStart\(\s*\)/, "logSessionStart() without an account is not allowed");
  assert.match(appSource, /logSessionStart\(session\.user\?\.id\)/);
});
