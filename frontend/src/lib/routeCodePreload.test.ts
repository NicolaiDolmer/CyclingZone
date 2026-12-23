// #8009: sidens kode hentes, når et internt link trykkes ned, får fokus eller
// holdes under musen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
// @ts-expect-error jsdom har ingen typer installeret; kun testen bruger det.
import { JSDOM } from "jsdom";
import {
  findPreloadPage,
  installPreloadErrorShield,
  installRouteCodePreload,
  shouldSkipPreload,
} from "./routeCodePreload.ts";
import { installChunkReloadHandlers } from "./chunkErrors.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function setup(html: string, { preload }: { preload?: () => Promise<unknown> } = {}) {
  const dom = new JSDOM(`<body>${html}</body>`, { url: "https://cyclingzone.org/dashboard" });
  const win = dom.window as unknown as Window;
  const calls: string[] = [];
  const page = (name: string) => ({
    preload: () => {
      calls.push(name);
      return preload ? preload() : Promise.resolve();
    },
  });
  const uninstall = installRouteCodePreload({
    routes: [
      { path: "/team", page: page("team") },
      { path: "/riders/:id", page: page("rider") },
    ],
    target: win,
    hoverDelayMs: 5,
  });
  const fire = (selector: string, type: string, init: Record<string, unknown> = {}) => {
    const event = new dom.window.Event(type, { bubbles: true });
    Object.assign(event, { button: 0, pointerType: "mouse", ...init });
    dom.window.document.querySelector(selector)!.dispatchEvent(event);
  };
  return { dom, win, calls, fire, uninstall };
}

test("tryk på et internt link henter sidens kode én gang", () => {
  const { calls, fire } = setup('<a id="t" href="/team"><span id="s">Hold</span></a><a id="r" href="/riders/abc">R</a>');
  fire("#s", "pointerdown");
  fire("#t", "pointerdown");
  fire("#t", "focusin");
  fire("#r", "focusin");
  assert.deepEqual(calls, ["team", "rider"]);
});

test("eksterne links, nyt faneblad, download, højreklik og ukendte sider henter intet", () => {
  const { calls, fire } = setup(
    '<a id="ext" href="https://example.com/team">x</a><a id="blank" href="/team" target="_blank">x</a>'
      + '<a id="dl" href="/team" download>x</a><a id="admin" href="/admin/season">x</a>'
      + '<a id="t" href="/team">x</a><button id="b">x</button>',
  );
  for (const id of ["#ext", "#blank", "#dl", "#admin", "#b"]) fire(id, "pointerdown");
  fire("#t", "pointerdown", { button: 2 });
  fire("#t", "pointerdown", { ctrlKey: true });
  assert.deepEqual(calls, []);
});

test("musen skal blive kort på linket; berøring venter på pointerdown", async () => {
  const { calls, fire, dom } = setup('<a id="t" href="/team">x</a><a id="r" href="/riders/abc">R</a><p id="p">x</p>');
  fire("#t", "pointerover");
  fire("#t", "pointerout", { relatedTarget: dom.window.document.querySelector("#p") });
  fire("#r", "pointerover", { pointerType: "touch" });
  await sleep(30);
  assert.deepEqual(calls, []);
  fire("#t", "pointerover");
  await sleep(30);
  assert.deepEqual(calls, ["team"]);
});

test("Save-Data, langsom forbindelse og offline springes over", () => {
  assert.equal(shouldSkipPreload(undefined), false);
  assert.equal(shouldSkipPreload({}), false);
  assert.equal(shouldSkipPreload({ connection: { effectiveType: "4g" } }), false);
  assert.equal(shouldSkipPreload({ connection: { saveData: true, effectiveType: "4g" } }), true);
  assert.equal(shouldSkipPreload({ connection: { effectiveType: "2g" } }), true);
  assert.equal(shouldSkipPreload({ connection: { effectiveType: "slow-2g" } }), true);
  assert.equal(shouldSkipPreload({ onLine: false }), true);
});

function installRecovery(win: Window) {
  const scheduled: Array<() => unknown> = [];
  // Samme rækkefølge som i appen: skjoldet først, derefter recovery-handlerne.
  installPreloadErrorShield(win);
  (installChunkReloadHandlers as (options: Record<string, unknown>) => () => void)({
    target: win,
    release: "rel-preload",
    storage: { getItem: () => null, setItem: () => {} },
    reload: () => {},
    schedule: (fn: () => unknown) => { scheduled.push(fn); },
  });
  return scheduled;
}

function preloadError(dom: { window: { Event: typeof Event; dispatchEvent: (e: Event) => boolean } }, error: Error) {
  const event = Object.assign(new dom.window.Event("vite:preloadError", { cancelable: true }), { payload: error });
  return dom.window.dispatchEvent(event);
}

// Som lazyWithRetry.preload(): en fejl kommer ud som værdi.
function deferredPreload() {
  let fail: (error: Error) => void = () => {};
  const preload = () => new Promise((resolve) => { fail = (preloadError) => resolve({ preloadError }); });
  return { preload, fail: (error: Error) => fail(error) };
}

test("en fejlet hentning på forhånd viser intet og udløser ingen genindlæsning", async () => {
  const pendingPage = deferredPreload();
  const { win, dom, fire } = setup('<a id="t" href="/team">x</a>', { preload: pendingPage.preload });
  const scheduled = installRecovery(win);

  fire("#t", "pointerdown");
  const error = new Error("Failed to fetch dynamically imported module");
  assert.equal(preloadError(dom, error), true, "eventet må ikke preventDefault'es; Vite skal kaste videre");
  pendingPage.fail(error);
  await sleep(0);
  assert.equal(scheduled.length, 0, "recovery-reloadet må ikke planlægges for en hentning på forhånd");

  preloadError(dom, new Error("senere fejl"));
  assert.equal(scheduled.length, 1, "en fejl uden for hentningen går til den normale recovery");
});

test("en anden imports fejl under en hentning får stadig sin recovery bagefter", async () => {
  const pendingPage = deferredPreload();
  const { win, dom, fire } = setup('<a id="t" href="/team">x</a>', { preload: pendingPage.preload });
  const scheduled = installRecovery(win);

  const seen: Array<Event & { payload?: unknown }> = [];
  win.addEventListener("vite:preloadError", (event) => { seen.push(event); });

  fire("#t", "pointerdown");
  const other = new Error("en anden import");
  const original = Object.assign(new dom.window.Event("vite:preloadError", { cancelable: true }), { payload: other });
  dom.window.dispatchEvent(original);
  assert.equal(scheduled.length, 0);
  pendingPage.fail(new Error("sidens egen fejl"));
  await sleep(0);
  assert.equal(scheduled.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].payload, other);
  // jsdom sender gerne samme event igen; Chromium leverer det ikke.
  assert.notEqual(seen[0], original, "der skal sendes et nyt event");
});

// Hele vejen gennem den rigtige recovery: ventetid, netværksprøve og budget er
// åbne, så et reload bliver talt, hvis noget beder om det.
function installCountingRecovery(win: Window) {
  const count = { reloads: 0 };
  const store = new Map<string, string>();
  installPreloadErrorShield(win);
  (installChunkReloadHandlers as (options: Record<string, unknown>) => () => void)({
    target: win,
    release: "rel-preload",
    storage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    },
    reload: () => { count.reloads += 1; },
    delayMs: 0,
    fetchFn: async () => ({ ok: true }),
  });
  return count;
}

for (const [kind, message] of [
  ["sidens kode", "Failed to fetch dynamically imported module: https://cyclingzone.org/assets/TeamPage-x.js"],
  ["et stylesheet", "Unable to preload CSS for https://cyclingzone.org/assets/flag-icons-x.css"],
]) {
  test(`fejler ${kind} på forhånd, genindlæses siden aldrig, heller ikke ved klik på et andet link`, async () => {
    const pendingPage = deferredPreload();
    const { win, dom, fire } = setup(
      '<a id="t" href="/team">x</a><a id="other" href="/help">y</a>',
      { preload: pendingPage.preload },
    );
    const count = installCountingRecovery(win);
    const doc = dom.window.document;

    fire("#t", "pointerdown");
    const error = new Error(message);
    preloadError(dom, error);
    pendingPage.fail(error);
    await sleep(20);
    assert.equal(count.reloads, 0, "efter den fejlede hentning");

    for (const id of ["#other", "#t"]) {
      fire(id, "pointerdown");
      fire(id, "click");
    }
    // Forbindelsen er stadig nede: alt, et klik eventuelt satte ind, fejler også.
    for (const link of doc.querySelectorAll("link")) link.dispatchEvent(new dom.window.Event("error"));
    await sleep(20);
    assert.equal(count.reloads, 0, "efter klik");

    // Kontrol: tælleren virker, og en ægte fejl under navigation får sin recovery.
    preloadError(dom, new Error("fejl under navigation"));
    await sleep(20);
    assert.equal(count.reloads, 1);
  });
}

test("findPreloadPage vælger den mest præcise rute", () => {
  const routes = [
    { path: "/auctions", page: { preload: async () => "a" } },
    { path: "/auctions/history", page: { preload: async () => "h" } },
  ];
  assert.equal(findPreloadPage(routes, "/auctions/history"), routes[1].page);
  assert.equal(findPreloadPage(routes, "/auctions/"), routes[0].page);
  assert.equal(findPreloadPage(routes, "/findes-ikke"), null);
  // Det faste redirect /races/strategy må ikke rammes af løbssidens mønster.
  const race = { path: "/races/:raceId", page: { preload: async () => "r" } };
  assert.equal(findPreloadPage([race, { path: "/races/strategy", page: {} }], "/races/strategy")?.preload, undefined);
});

test("App.jsx: hver forhåndshentet side er den samme som rutens, og ingen adminsider", () => {
  const app = readFileSync(join(__dirname, "..", "App.jsx"), "utf8");
  const table = app.match(/const PRELOAD_TABLE = \[([\s\S]*?)\n\];/)![1];
  const entries = [...table.matchAll(/\["([^"]+)", (\w+)\]/g)].map(([, path, page]) => ({ path, page }));
  assert.ok(entries.length > 30);
  for (const { path, page } of entries) {
    assert.doesNotMatch(path, /^\/admin/);
    const at = Math.max(app.indexOf(`path="${path}"`), app.indexOf(`path="${path.slice(1)}"`));
    assert.ok(at > 0, `ingen rute for ${path}`);
    // /login går gennem LoginRoute, der selv renderer LoginPage.
    if (path !== "/login") assert.match(app.slice(at, at + 250), new RegExp(`\\b${page}\\b`), path);
  }
  assert.match(app, /\["\/races\/strategy", \{\}\]/);
  assert.match(app, /installRouteCodePreload\(\{ routes: PRELOAD_ROUTES \}\)/);
});

test("skjoldet registreres ved import, før main.jsx installerer recovery-handlerne", () => {
  const lib = readFileSync(join(__dirname, "routeCodePreload.ts"), "utf8");
  assert.match(lib, /^if \(typeof window !== "undefined"\) installPreloadErrorShield\(window\);/m);
  const main = readFileSync(join(__dirname, "..", "main.jsx"), "utf8");
  assert.match(main, /^import App from "\.\/App\.jsx";/m);
  assert.match(main, /^installChunkReloadHandlers\(/m);
});
