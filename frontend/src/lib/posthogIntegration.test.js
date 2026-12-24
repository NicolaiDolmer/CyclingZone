// #4321 — PostHog (EU), variant A (ejer 6/10): cookieløs før login,
// identify efter login, kører for alle undtagen dem der aktivt har afvist.
//
// Tre slags dækning i én fil:
//   1. Runtime: posthogClient.js kan importeres direkte (rene afhængigheder,
//      import.meta.env optional-chained), så vi kan bevise at intet starter og
//      intet kaster uden for PROD.
//   2. Runtime mod den ÆGTE posthog-js-lite-pakke: createPosthogClient() med
//      vores init-konfiguration må aldrig røre cookies, localStorage eller
//      sessionStorage, heller ikke ved identify/opt-out/opt-in/reset.
//   3. Kilde-vagt: gate-wiringen, init-konfigurationen og reverse-proxy-
//      rewritene kan ikke aflæses runtime i node --test (JSX + Vercel-config),
//      så de vagtes på kildeteksten. Samme mønster som
//      App.analyticsBoundary.test.js.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";

import {
  POSTHOG_ENABLED,
  POSTHOG_OPTIONS,
  isPosthogStarted,
  isPosthogCapturing,
  isPosthogAllowed,
  isInternalPosthogUser,
  resolveEffectiveConsent,
  createPosthogClient,
  buildPosthogEventProperties,
  startPosthog,
  capturePosthogEvent,
  capturePosthogPageview,
  identifyPosthog,
  resetPosthog,
  optOutPosthog,
} from "./posthogClient.js";
import { isTeamNewlyCreated, TEAM_CREATED_WINDOW_MS } from "./teamDrafted.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const clientSource = readFileSync(join(__dirname, "posthogClient.js"), "utf8");
const integrationSource = readFileSync(join(__dirname, "posthogIntegration.jsx"), "utf8");
const logEventSource = readFileSync(join(__dirname, "logEvent.js"), "utf8");
const vercelConfig = JSON.parse(
  readFileSync(join(__dirname, "..", "..", "vercel.json"), "utf8"),
);

test("the capture bridge is inert before the optional SDK and forwards to its current gate", async () => {
  const bridge = await import(new URL("./posthogCapture.ts?test", import.meta.url).href);
  assert.equal(bridge.isPosthogCapturing(), false);
  assert.doesNotThrow(() => bridge.capturePosthogEvent("fixture"));
  const capture = test.mock.fn();
  let allowed = false;
  bridge.registerPosthogCapture({ isCapturing: () => allowed, capture });
  const properties = { example: true };
  const options = { userId: "fixture-user" };
  bridge.capturePosthogEvent("fixture", properties, options);
  assert.equal(capture.mock.callCount(), 0);
  allowed = true;
  assert.equal(bridge.isPosthogCapturing(), true);
  bridge.capturePosthogEvent("fixture", properties, options);
  assert.deepEqual(capture.mock.calls[0].arguments, ["fixture", properties, options]);
});

test("PostHog er slået fra uden PROD (og dermed i test/dev)", () => {
  assert.equal(POSTHOG_ENABLED, false);
});

// Der må ALDRIG ligge en project-token i repoet: gitleaks i CI og repoets
// secret-sanitize-hook bider begge på mønstret, og en hardcodet nøgle blokerer
// enhver PR. Token-præfikset stykkes sammen her, netop så denne vagt ikke selv
// bliver det fund den skal forhindre.
const TOKEN_PATTERN = new RegExp(`ph${"c"}_[A-Za-z0-9]`);

test("ingen fallback-token i koden — nøglen kommer kun fra env", () => {
  assert.doesNotMatch(clientSource, TOKEN_PATTERN, "hardcodet PostHog-token i posthogClient.js");
  assert.doesNotMatch(clientSource, /FALLBACK_KEY/, "ingen fallback-konstant må genindføres");
  assert.match(
    clientSource,
    /const PROJECT_KEY = import\.meta\.env\?\.VITE_POSTHOG_KEY;/,
    "nøglen læses udelukkende fra VITE_POSTHOG_KEY, uden ||-fallback",
  );
  assert.match(
    clientSource,
    /export const POSTHOG_ENABLED = Boolean\(import\.meta\.env\?\.PROD\) && Boolean\(PROJECT_KEY\);/,
    "integrationen skal kræve både PROD og en env-nøgle",
  );
});

test("uden VITE_POSTHOG_KEY er integrationen en tavs no-op", async () => {
  // node --test kører uden Vite, så import.meta.env er undefined: præcis samme
  // tilstand som et deploy hvor nøglen mangler. Intet må starte, intet kaste.
  assert.equal(POSTHOG_ENABLED, false, "ingen env-nøgle ⇒ slået fra");
  await startPosthog();
  assert.equal(isPosthogStarted(), false, "SDK'et må ikke starte uden nøgle");
  assert.equal(isPosthogCapturing(), false);
  assert.doesNotThrow(() => capturePosthogEvent("auction_bid_placed", { amount: 1 }));
});

test("capture/identify/reset/optOut er tavse no-ops før SDK'et er startet", () => {
  // Spejlingen fra logEvent.js må aldrig kaste eller blokere — player_events
  // i Postgres er sandheden og skal skrives uanset PostHogs tilstand.
  assert.doesNotThrow(() => capturePosthogEvent("auction_bid_placed", { amount: 1 }));
  assert.doesNotThrow(() => capturePosthogEvent("first_bid", {}, { userId: "u-1" }));
  assert.doesNotThrow(() => capturePosthogPageview());
  assert.doesNotThrow(() => identifyPosthog("00000000-0000-0000-0000-000000000000"));
  assert.doesNotThrow(() => resetPosthog());
  assert.doesNotThrow(() => optOutPosthog());
  assert.equal(isPosthogStarted(), false);
});

// --- Gate-matrix (ejer 6/10) --------------------------------------------------
// PostHog kører for alle UNDTAGEN dem der aktivt har afvist analytics.

const ACCEPTED = { version: 1, necessary: true, analytics: true, marketing: false, email_marketing: false, updated_at: "2026-10-01T10:00:00.000Z" };
const REJECTED = { version: 1, necessary: true, analytics: false, marketing: false, email_marketing: false, updated_at: "2026-10-01T10:00:00.000Z" };
// Tilbagekaldt = accepteret først, senere slået fra: et nyere besvaret objekt.
const REVOKED = { ...ACCEPTED, analytics: false, updated_at: "2026-10-05T10:00:00.000Z" };

test("gate: ubesvaret banner ⇒ PostHog kører (cookieløst)", () => {
  assert.equal(isPosthogAllowed(null), true);
  assert.equal(isPosthogAllowed(undefined), true);
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(null, null)), true);
});

test("gate: aktivt afvist ⇒ PostHog kører IKKE", () => {
  assert.equal(isPosthogAllowed(REJECTED), false);
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(REJECTED, null)), false);
});

test("gate: accepteret ⇒ PostHog kører", () => {
  assert.equal(isPosthogAllowed(ACCEPTED), true);
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(ACCEPTED, null)), true);
});

test("gate: tilbagekaldt (accepteret → afvist) ⇒ PostHog kører IKKE", () => {
  assert.equal(isPosthogAllowed(REVOKED), false);
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(REVOKED, null)), false);
});

test("gate: besvaret objekt uden analytics: true tæller som afvisning (samme normalisering som consent.jsx)", () => {
  assert.equal(isPosthogAllowed({ necessary: true }), false);
  assert.equal(isPosthogAllowed({ analytics: "true" }), false);
});

test("gate: en afvisning lokalt ELLER i DB lukker (mest restriktive vinder)", () => {
  // Afvist på enhed A, første besøg på enhed B: lokalt ubesvaret, profilen
  // bærer afvisningen ⇒ ingen PostHog, og dermed ingen identify.
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(null, REJECTED)), false);
  // Lokalt accepteret, men DB siger afvist ⇒ lukket.
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(ACCEPTED, REJECTED)), false);
  // Afviser NU i banneret mens DB-skrivningen stadig er undervejs (profilen
  // bærer det gamle ja) ⇒ lukket med det samme, ikke først når DB svarer.
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(REVOKED, ACCEPTED)), false);
  // Begge accepteret ⇒ åben.
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(ACCEPTED, ACCEPTED)), true);
  // Lokalt ubesvaret, DB accepteret ⇒ åben.
  assert.equal(isPosthogAllowed(resolveEffectiveConsent(null, ACCEPTED)), true);
});

// --- Memory-persistence mod den ægte posthog-js-lite -------------------------

function makeSpyStorage(log, label) {
  const data = new Map();
  return {
    getItem(key) { log.push(`${label}.getItem`); return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { log.push(`${label}.setItem:${key}`); data.set(key, String(value)); },
    removeItem(key) { log.push(`${label}.removeItem:${key}`); data.delete(key); },
    clear() { log.push(`${label}.clear`); data.clear(); },
    key() { return null; },
    get length() { return data.size; },
  };
}

// Et minimalt browser-miljø med spioner på al storage. Returnerer en
// restore-funktion, så globalThis efterlades som før.
function installFakeBrowser() {
  const writes = [];
  const sent = [];
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    fetch: globalThis.fetch,
  };
  const localStorage = makeSpyStorage(writes, "localStorage");
  const sessionStorage = makeSpyStorage(writes, "sessionStorage");
  const document = { referrer: "" };
  Object.defineProperty(document, "cookie", {
    get() { return ""; },
    set(value) { writes.push(`document.cookie=${value}`); },
    configurable: true,
  });
  const window = {
    localStorage,
    sessionStorage,
    document,
    navigator: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0", vendor: "", language: "en" },
    location: { href: "https://cyclingzone.org/dashboard", host: "cyclingzone.org", pathname: "/dashboard", search: "" },
    screen: { height: 800, width: 1280 },
    devicePixelRatio: 1,
  };
  globalThis.window = window;
  globalThis.document = document;
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.fetch = async (url, options) => {
    sent.push({ url: String(url), body: options?.body ? JSON.parse(options.body) : null, keepalive: options?.keepalive });
    return { status: 200, ok: true, text: async () => "{}", json: async () => ({}) };
  };
  const restore = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  };
  return { writes, sent, restore };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const sentEventNames = (sent) =>
  sent.flatMap((req) => (req.body?.batch || []).map((ev) => ev.event));

test("init-konfigurationen er cookieløs: persistence 'memory'", () => {
  assert.equal(POSTHOG_OPTIONS.persistence, "memory");
  assert.match(clientSource, /persistence: "memory"/);
});

test("memory-persistence: SDK'et skriver ALDRIG cookies, localStorage eller sessionStorage", async () => {
  const env = installFakeBrowser();
  try {
    const { PostHog } = await import("posthog-js-lite");
    const client = createPosthogClient(PostHog, "test-project-key");

    client.capture("$pageview", {});
    client.identify("11111111-1111-1111-1111-111111111111");
    client.capture("first_bid", {});
    await Promise.resolve(client.optOut());
    client.capture("auction_bid_placed", { amount: 1 });
    await Promise.resolve(client.optIn());
    client.capture("auction_view", {});
    client.reset();
    client.capture("$pageview", {});
    await settle();

    assert.deepEqual(
      env.writes,
      [],
      "ingen cookie-, localStorage- eller sessionStorage-skrivning, heller ikke support-proben",
    );
    // Events gik stadig afsted gennem reverse proxyen (memory ≠ slukket).
    assert.ok(env.sent.length > 0, "events skal stadig sendes");
    assert.ok(env.sent.every((req) => req.url.startsWith("/ingest/")), "kun gennem /ingest");
    const names = sentEventNames(env.sent);
    assert.ok(names.includes("first_bid"), "events efter identify sendes");
    assert.ok(!names.includes("auction_bid_placed"), "opt-out stopper afsendelsen med det samme");
    assert.ok(names.includes("auction_view"), "opt-in genoptager afsendelsen");
  } finally {
    env.restore();
  }
});

test("memory-persistence: opt-out og anonym id lever kun i klient-instansen", async () => {
  const env = installFakeBrowser();
  try {
    const { PostHog } = await import("posthog-js-lite");
    const first = createPosthogClient(PostHog, "test-project-key");
    const firstAnonId = first.getAnonymousId();
    await Promise.resolve(first.optOut());
    assert.equal(first.optedOut, true);

    // En ny instans svarer til næste page load: intet er husket.
    const second = createPosthogClient(PostHog, "test-project-key");
    assert.equal(second.optedOut, false, "opt-out må ikke overleve page load (intet er persisteret)");
    assert.notEqual(second.getAnonymousId(), firstAnonId, "ny anonym id pr. page load");
    assert.deepEqual(env.writes, [], "hverken opt-out eller anonym id rammer browser-storage");
  } finally {
    env.restore();
  }
});

test("kontrol: uden MemoryOnlyPostHog prober lite localStorage selv ved persistence 'memory'", async () => {
  // Hvis denne fejler, har posthog-js-lite fjernet support-proben, og
  // getWindow()-omvejen i posthogClient.js (memoryOnlyClass) kan forenkles.
  const env = installFakeBrowser();
  try {
    const { PostHog } = await import("posthog-js-lite");
    new PostHog("test-project-key", { ...POSTHOG_OPTIONS });
    assert.ok(
      env.writes.some((w) => w.includes("__mplssupport__")),
      "lite's support-probe skriver til storage; derfor findes memoryOnlyClass",
    );
  } finally {
    env.restore();
  }
});

test("memoryOnlyClass: getWindow() er tom under konstruktionen og normal bagefter", () => {
  const block = clientSource.slice(clientSource.indexOf("function memoryOnlyClass"));
  assert.match(block, /return this\.czConstructed \? super\.getWindow\(\) : undefined;/);
  assert.match(clientSource, /const MemoryOnlyPostHog = memoryOnlyClass\(PostHog\);/);
  assert.match(
    clientSource.slice(clientSource.indexOf("export async function startPosthog")),
    /client = createPosthogClient\(PostHog, PROJECT_KEY\);/,
    "startPosthog() skal bygge klienten gennem createPosthogClient",
  );
});

// --- Gate-wiringen i posthogIntegration.jsx ----------------------------------

test("posthogIntegration.jsx: gaten er isPosthogAllowed, ikke analytics-ja", () => {
  assert.match(integrationSource, /isPosthogAllowed\(effectiveConsent\)/);
  assert.match(
    integrationSource,
    /resolveEffectiveConsent\(\s*hasResponded \? consent : null,\s*profile\?\.consent_preferences,?\s*\)/,
    "ubesvaret lokalt = null; DB-samtykket fra profilen skal med",
  );
  assert.doesNotMatch(
    integrationSource,
    /hasConsent\("analytics"\)/,
    "PostHog må ikke længere kræve et aktivt analytics-ja (ejer 6/10)",
  );
  const startIndex = integrationSource.indexOf("startPosthog()");
  assert.ok(startIndex !== -1, "integrationen skal kalde startPosthog()");
  const beforeStart = integrationSource.slice(0, startIndex);
  assert.match(
    beforeStart,
    /if \(!posthogOn\) \{[\s\S]*optOutPosthog\(\)/,
    "afvisning undervejs skal opte ud FØR nogen start-sti",
  );
});

test("posthogIntegration.jsx: identify venter på profilen og bruger kun UUID'et", () => {
  assert.match(integrationSource, /const profileReady = Boolean\(userId\) && !profileLoading && teamLookupDone;/);
  assert.match(integrationSource, /identifyPosthog\(userId, user\.user_metadata\?\.attribution\)/);
  assert.match(integrationSource, /resetPosthog\(\)/, "logout skal resette");
  assert.doesNotMatch(integrationSource, /identifyPosthog\([^)]*(email|name)/i);
});

test("init-konfigurationen holder de besluttede grænser (#4321, #5055)", () => {
  assert.match(clientSource, /host: API_HOST/);
  assert.match(clientSource, /const API_HOST = "\/ingest"/, "reverse proxy, ikke eu.i.posthog.com direkte");
  assert.match(clientSource, /autocapture: false/, "vi spejler egne events, ikke DOM-klik");
  assert.match(clientSource, /personProfiles: "identified_only"/);
  assert.match(
    clientSource,
    /captureHistoryEvents: false/,
    "SPA: $pageview fyres manuelt pr. route, ikke via en history-patch",
  );
  assert.match(
    clientSource,
    /import\("posthog-js-lite"\)/,
    "SDK'et skal lazy-loades, ikke ligge i main bundle",
  );
  // #5055: posthog-js' 88,7 KB bar autocapture, session replay, surveys,
  // toolbar og exception-capture — alt sammen slået fra hos os. Vagten holder
  // den tunge pakke ude, så et fremtidigt "bare lige" ikke trækker den ind igen.
  assert.doesNotMatch(
    clientSource,
    /"posthog-js"|'posthog-js'/,
    "posthog-js må ikke genindføres — lite dækker init/capture/identify/reset/opt-out",
  );
});

test("lite-specifikke valg: ingen tabte events, ingen ekstra rundture (#5055)", () => {
  // Lite har INGEN pagehide/sendBeacon-flush. Med default-batchen (20 events /
  // 10 s) ville $pageview fra en besøgende der forlader siden hurtigt gå tabt —
  // netop bounce-tilfældet. flushAt: 1 sender hvert event med det samme.
  assert.equal(POSTHOG_OPTIONS.flushAt, 1, "hvert event skal sendes med det samme");
  assert.equal(POSTHOG_OPTIONS.preloadFeatureFlags, false, "vi bruger ingen feature flags");
  assert.equal(POSTHOG_OPTIONS.disableSurveys, true, "vi bruger ingen surveys");
});

test("genoptaget samtykke ophæver et opt-out i samme page load (#5055)", () => {
  const startBlock = clientSource.slice(clientSource.indexOf("export async function startPosthog"));
  // Begge veje: en helt ny klient OG en der allerede kører (afvist og givet
  // igen i samme page load, hvor startPosthog() returnerer tidligt).
  assert.equal(
    (startBlock.match(/optIn\(\);/g) || []).length,
    2,
    "både den tidlige retur for en kørende klient og den nye klient skal kalde optIn()",
  );
});

test("identify sender kun UUID'et videre, aldrig e-mail eller navn (#2041)", () => {
  const identifyBlock = clientSource.slice(clientSource.indexOf("export function identifyPosthog"));
  assert.doesNotMatch(
    identifyBlock.slice(0, identifyBlock.indexOf("}\n\n")),
    /email|name|username/i,
    "identify må kun få den interne UUID",
  );
});

// PostHog's egen anvisning for Vercel (posthog.com/docs/advanced/proxy/vercel)
// er tre rewrites: /static og /array til eu-assets.i.posthog.com, resten til
// eu.i.posthog.com. De SKAL ligge før SPA-fallbacken, ellers sluger app.html
// dem, og adblocker-omgåelsen falder på gulvet uden at nogen opdager det.
test("vercel.json: /ingest-rewritene peger på EU og ligger før SPA-fallbacken", () => {
  const sources = vercelConfig.rewrites.map((r) => r.source);
  const fallbackIndex = vercelConfig.rewrites.findIndex((r) => r.destination === "/app.html");
  const staticIndex = sources.indexOf("/ingest/static/:path(.*)");
  const arrayIndex = sources.indexOf("/ingest/array/:path(.*)");
  const catchAllIndex = sources.indexOf("/ingest/:path(.*)");

  assert.ok(staticIndex !== -1 && arrayIndex !== -1 && catchAllIndex !== -1, "alle tre /ingest-rewrites skal findes");
  assert.ok(fallbackIndex !== -1, "SPA-fallbacken skal findes");
  assert.ok(catchAllIndex < fallbackIndex, "/ingest må ikke ligge efter SPA-fallbacken");
  assert.ok(staticIndex < catchAllIndex && arrayIndex < catchAllIndex, "asset-rewritene skal ligge før catch-all'en");

  assert.equal(
    vercelConfig.rewrites[staticIndex].destination,
    "https://eu-assets.i.posthog.com/static/:path",
  );
  assert.equal(
    vercelConfig.rewrites[catchAllIndex].destination,
    "https://eu.i.posthog.com/:path",
  );
});

// --- logEvent.js: to adskilte gates ------------------------------------------

test("logEvent.js spejler til PostHog uden at røre Postgres-skrivningen", () => {
  assert.match(logEventSource, /import \{ capturePosthogEvent, isPosthogCapturing \} from "\.\/posthogCapture\.ts"/);
  const inserts = logEventSource.match(/supabase\.from\("player_events"\)\.insert\(/g) || [];
  assert.equal(inserts.length, 3, "de tre player_events-inserts skal stå uændrede tilbage");
  const mirrors = logEventSource.match(/mirrorToPosthog\(/g) || [];
  // 1 definition + 3 kaldsteder (logEvent, logFirstEvent, flushPendingSignup).
  assert.equal(mirrors.length, 4, "hvert player_event skal spejles præcis ét sted");
});

test("logEvent.js: spejlingen følger PostHog-gaten, Postgres beholder samtykke-kravet", () => {
  for (const fn of ["async function _logEvent", "async function _logFirstEvent", "async function _flushPendingSignup"]) {
    const start = logEventSource.indexOf(fn);
    assert.ok(start !== -1, `${fn} skal findes`);
    const body = logEventSource.slice(start, logEventSource.indexOf("\n}\n", start));
    // Ingen tidlig retur på analytics-samtykket alene: så ville PostHog-spejlingen
    // stadig hænge på player_events-samtykket.
    assert.doesNotMatch(body, /if \(!hasAnalyticsConsent\(\)\) return;/, `${fn}: spejlingen må ikke kræve analytics-ja`);
    assert.match(body, /activeSinks\(\)/, `${fn}: skal læse begge gates`);
    // Postgres-skrivningen skal stadig være bag toPostgres.
    const insertIndex = body.indexOf('supabase.from("player_events").insert(');
    assert.ok(insertIndex !== -1);
    assert.match(body.slice(0, insertIndex), /if \(!toPostgres\) (return;|\{)/, `${fn}: insert kun med analytics-ja`);
  }
  assert.match(
    logEventSource,
    /function activeSinks\(\) \{\s*return \{ toPostgres: hasAnalyticsConsent\(\), toPosthog: isPosthogCapturing\(\) \};/,
  );
});

test("team_created: kun nye hold tæller, så eksisterende brugere ikke fyrer ved deploy", () => {
  const now = Date.parse("2026-10-06T12:00:00.000Z");
  const day = 24 * 60 * 60 * 1000;
  assert.equal(isTeamNewlyCreated("2026-10-06T11:59:00.000Z", now), true, "lige oprettet");
  assert.equal(isTeamNewlyCreated(new Date(now - TEAM_CREATED_WINDOW_MS + 1000).toISOString(), now), true);
  assert.equal(isTeamNewlyCreated(new Date(now - TEAM_CREATED_WINDOW_MS - day).toISOString(), now), false, "gammelt hold");
  assert.equal(isTeamNewlyCreated(null, now), false);
  assert.equal(isTeamNewlyCreated("ikke-en-dato", now), false);
  assert.equal(isTeamNewlyCreated(new Date(now + day).toISOString(), now), false, "fremtid = urimelig værdi");
});

test("kerne-rejsen: team_created og first_training er navngivne events (#4321)", () => {
  const match = logEventSource.match(/KNOWN_EVENTS = Object\.freeze\(\[([\s\S]*?)\]\);/);
  assert.ok(match);
  const names = [...match[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
  for (const name of ["signup", "team_created", "first_bid", "first_training"]) {
    assert.ok(names.includes(name), `${name} skal stå i KNOWN_EVENTS`);
  }
  assert.match(logEventSource, /logFirstEvent\("first_training", \{ via: name \}\)/);
  assert.match(logEventSource, /logFirstEvent\("team_created", \{\}\)/);
  // team_created kædes efter signup-flushen, så PostHog ser signup først.
  assert.match(logEventSource, /signupFlushInFlight\.then\(\(\) => logFirstEvent\("team_created"/);
});

// #7811: ejer og testkonti sorteres fra ved kilden.
test("isInternalPosthogUser: admin og testhold er interne, almindelige spillere ikke", () => {
  assert.equal(isInternalPosthogUser({ role: "admin" }), true);
  assert.equal(isInternalPosthogUser({ role: "manager", teamIsTestAccount: true }), true);
  assert.equal(isInternalPosthogUser({ role: "manager", teamIsTestAccount: false }), false);
  assert.equal(isInternalPosthogUser({ role: "manager", teamIsTestAccount: null }), false);
  assert.equal(isInternalPosthogUser({}), false);
  assert.equal(isInternalPosthogUser(), false);
});

test("integrationen slår internt hold op og lukker gaten for interne brugere", () => {
  assert.match(integrationSource, /isInternalPosthogUser\(/);
  assert.match(integrationSource, /from\("teams"\)\s*\.select\("is_test_account"\)/);
  assert.match(integrationSource, /isPosthogAllowed\(effectiveConsent\) && !isInternal/);
  assert.match(integrationSource, /Boolean\(userId\) && !profileLoading && teamLookupDone/);
});

test("#7811: en start der lander efter lukket gate opter ud", () => {
  const src = readFileSync(new URL("./posthogIntegration.jsx", import.meta.url), "utf8");
  assert.match(src, /if \(cancelled\) \{\s*if \(!posthogOnRef\.current\) optOutPosthog\(\);/);
});

test("the real SDK sends first-touch properties and strips click IDs from URLs", async () => {
  const env = installFakeBrowser();
  try {
    window.location.href += "?utm_campaign=later&fbclid=private";
    Object.defineProperty(document, "referrer", { value: "https://example.org/?utm_source=original&gclid=private" });
    const { PostHog } = await import("posthog-js-lite");
    const client = createPosthogClient(PostHog, "test-project-key");
    const campaign = { utm_source: "example-source", utm_campaign: "original" };
    client.identify("11111111-1111-1111-1111-111111111111");
    client.capture("signup", buildPosthogEventProperties("signup", {}, campaign, window.location.search));
    await settle();
    const signup = env.sent.flatMap((request) => request.body?.batch || []).find((event) => event.event === "signup");
    assert.equal(signup.properties.utm_campaign, "original");
    assert.deepEqual(signup.properties.$set_once, campaign);
    assert.equal(new URL(signup.properties.$current_url).searchParams.has("fbclid"), false);
    assert.equal(new URL(signup.properties.$referrer).searchParams.has("gclid"), false);
  } finally {
    env.restore();
  }
});

test("#9824: søgetekst og andre felter i adressen bliver aldrig sendt; utm, tab og view bliver", async () => {
  const env = installFakeBrowser();
  try {
    window.location.href = "https://cyclingzone.org/riders?q=Hemmelig+Tekst&min_value=5&tab=all&view=list&utm_source=mail#q=Hemmelig";
    Object.defineProperty(document, "referrer", { value: "https://cyclingzone.org/riders?q=Hemmelig" });
    const { PostHog } = await import("posthog-js-lite");
    const client = createPosthogClient(PostHog, "test-project-key");
    client.capture("$pageview", {
      $initial_current_url: "https://cyclingzone.org/riders?q=Hemmelig&tab=all",
      $session_entry_url: "/riders?q=Hemmelig#Hemmelig",
      $elements: [{ tag_name: "a", attr__href: "/riders?new_field=Hemmelig", nested: { href: "HTTPS://cyclingzone.org/riders#Hemmelig" } }],
      $set_once: { $initial_referrer: "https://example.org/?q=Hemmelig" },
      note: "Hvem? Mig",
    });
    client.identify("11111111-1111-1111-1111-111111111111", { $set_once: { $initial_current_url: "https://cyclingzone.org/riders?q=Hemmelig" } });
    await settle();
    const bodies = env.sent.map((request) => request.body).filter(Boolean);
    const event = bodies.flatMap((body) => body.batch || []).find((e) => e.event === "$pageview");
    assert.equal(event.properties.$current_url, "https://cyclingzone.org/riders?tab=all&view=list&utm_source=mail");
    assert.equal(event.properties.$referrer, "https://cyclingzone.org/riders");
    assert.equal(event.properties.$initial_current_url, "https://cyclingzone.org/riders?tab=all");
    assert.equal(event.properties.$elements[0].attr__href, "/riders");
    assert.equal(event.properties.note, "Hvem? Mig");
    assert.doesNotMatch(JSON.stringify(bodies), /Hemmelig/);
  } finally {
    env.restore();
  }
});

test("the real SDK must never send a Web Vitals payload containing player or personal data", async () => {
  const env = installFakeBrowser();
  try {
    window.location.href = "https://cyclingzone.org/riders/actual-rider?private_query=value#detail";
    window.location.pathname = "/riders/actual-rider";
    Object.defineProperty(document, "referrer", { value: "https://cyclingzone.org/teams/actual-team?internal=1" });

    const { PostHog } = await import("posthog-js-lite");
    const client = createPosthogClient(PostHog, "test-project-key");
    const allowed = { device_type: "mobile", page: "/riders/:id" };
    client.capture("web_vital_measured", allowed);
    await settle();
    const playerId = "11111111-1111-1111-1111-111111111111";
    client.identify(playerId);
    client.capture("web_vital_measured", allowed);
    client.capture("web_vital_measured", {
      ...allowed,
      user_id: playerId,
      team_id: "fixture-team",
      session_id: "fixture-session",
      email: "fixture@example.test",
      ip: "192.0.2.1",
      rider_name: "Fixture Rider",
      team_name: "Fixture Team",
    });
    client.capture("privacy_fixture_control", {});
    await settle();

    const batch = env.sent.flatMap(request => request.body?.batch || []);
    assert.ok(batch.some(event => event.event === "privacy_fixture_control"), "transport must be working");
    const vitals = batch.filter(event => event.event === "web_vital_measured");
    assert.doesNotMatch(JSON.stringify(vitals), /distinct_id|user_id|team_id|session_id|email|192\.0\.2\.1|Fixture (?:Rider|Team)/);
    assert.deepEqual(vitals, [], "the PostHog SDK must not send Web Vitals, even for an allowlisted input");
  } finally {
    env.restore();
  }
});

test("identify bruger profilens UUID når opslaget af sessionsmetadata fejler", async () => {
  const userId = "fixture-user";
  const identify = test.mock.fn();
  const getSession = test.mock.fn(async () => { throw new Error("storage unavailable"); });
  /** @type {Array<() => void | (() => void)>} */
  const effects = [];
  const source = integrationSource.replace(/^[\s\S]*?export default function /, "function ");

  // Komponenten returnerer null. Kør dens faktiske effects med en klar
  // brugerprofil og afsluttet holdopslag som fixture.
  runInNewContext(source + "\nPosthogIntegration();", {
    POSTHOG_ENABLED: true,
    useState: () => [{ userId, value: false }, () => {}],
    useRef: (current) => ({ current }),
    useEffect: (effect) => effects.push(effect),
    useLocation: () => ({ pathname: "/dashboard" }),
    useConsent: () => ({ consent: { analytics: true }, hasResponded: true }),
    useUserProfile: () => ({ userId, profile: { role: "manager" }, loading: false }),
    supabase: {
      auth: { getSession },
      from: () => ({ select: () => ({ eq: async () => ({ data: [], error: null }) }) }),
    },
    resolveEffectiveConsent,
    isPosthogAllowed,
    isInternalPosthogUser,
    startPosthog: async () => {},
    capturePosthogPageview: () => {},
    identifyPosthog: identify,
  });
  for (const effect of effects) effect();
  await setImmediate();

  assert.equal(getSession.mock.callCount(), 1);
  assert.equal(identify.mock.callCount(), 1);
  const args = identify.mock.calls[0].arguments;
  assert.equal(args.length, 1);
  assert.equal(args[0], userId);
});
