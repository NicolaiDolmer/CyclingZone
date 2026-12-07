// Selvtest for scripts/check-event-catalog.mjs. Tester de rene udtraeks-
// funktioner, saa en fremtidig aendring i logEvent.js's eller ANALYTICS_STACK.md's
// form fejler her i stedet for at goere guarden tavst blind.
//
//   node --test scripts/check-event-catalog.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import {
  extractKnownEvents, extractDocumentedEvents, extractFrozenList, collectCalls, findCatalogProblems,
  CALL_RE, SERVER_RE, TERNARY_CALL_RE,
} from "./check-event-catalog.mjs";

test("extractKnownEvents: laeser navnene ud af den frosne array-literal og ignorerer kommentarer", () => {
  const src = [
    'export const KNOWN_EVENTS = Object.freeze([',
    '  // "kommentar_event" er kun en kommentar og maa ikke blive til et event',
    '  "signup",',
    "  'first_bid',",
    ']);',
    'const OTHER = ["ikke_med"];',
  ].join("\n");
  const got = extractKnownEvents(src);
  assert.deepEqual([...got].sort(), ["first_bid", "signup"]);
  assert.ok(!got.has("ikke_med"), "navne uden for blokken maa ikke slippe med");
});

// #5369: kommentaren ved app_version_reload naevner sine outcome-vaerdier i
// anfoerselstegn. Foer fixet blev "arrived", "no_effect" og "deferred" laest som
// events og meldt som udokumenterede - guarden var roed paa en ren main.
test("extractKnownEvents: citerede ord i kommentarer er ikke events (#5369)", () => {
  const src = [
    'export const KNOWN_EVENTS = Object.freeze([',
    '  // app_version_reload baerer {outcome}: "arrived" (vi landede paa maalet),',
    '  // "no_effect" eller "deferred". Se `outcome` i event_data.',
    '  "app_version_reload", // trailing: "heller_ikke"',
    '  /* blok: "blok_kommentar"',
    '     over to linjer: "stadig_kommentar" */',
    '  "discord_invite_clicked",',
    ']);',
  ].join("\n");
  assert.deepEqual([...extractKnownEvents(src)].sort(), ["app_version_reload", "discord_invite_clicked"]);
});

test("extractKnownEvents: returnerer null hvis blokken er omdoebt (guarden skal fejle hoejlydt)", () => {
  assert.equal(extractKnownEvents("export const EVENTS = [];"), null);
});

test("extractDocumentedEvents: laeser foerste kolonne i §3-tabellerne og stopper ved naeste sektion", () => {
  const md = [
    "## 2. Samtykke",
    "| `ikke_et_event` | ja |",
    "",
    "## 3. Event-katalog",
    "| Event | Kendt |",
    "|---|---|",
    "| `signup` | ja |",
    "| `checkout_started` | server |",
    "",
    "## 4. Definitioner",
    "| `heller_ikke` | ja |",
  ].join("\n");
  const got = extractDocumentedEvents(md);
  assert.deepEqual([...got].sort(), ["checkout_started", "signup"]);
});

test("extractDocumentedEvents: returnerer null hvis §3 er omnummereret", () => {
  assert.equal(extractDocumentedEvents("## 1. Noget\n## 2. Andet\n"), null);
});

test("collectCalls: fanger baade logEvent og logFirstEvent med literal navn", () => {
  const src = [
    'logEvent("auction_view");',
    'logFirstEvent("first_bid", { x: 1 });',
    "logEvent('training_run_today', {});",
    "logEvent(dynamicName, {});",
  ].join("\n");
  assert.deepEqual([...collectCalls(src, CALL_RE)].sort(), ["auction_view", "first_bid", "training_run_today"]);
});

test("collectCalls: server-moenstret fanger event_name i en insert", () => {
  const src = '.insert({ team_id: t, event_name: "checkout_started", event_data: {} })';
  assert.deepEqual([...collectCalls(src, SERVER_RE)], ["checkout_started"]);
});

test("integration: det aegte repo er i sync (samme kontrakt som selve guarden)", async () => {
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const known = extractKnownEvents(readFileSync(path.join(root, "frontend", "src", "lib", "logEvent.js"), "utf8"));
  const documented = extractDocumentedEvents(readFileSync(path.join(root, "docs", "ANALYTICS_STACK.md"), "utf8"));
  assert.ok(known && known.size > 0, "KNOWN_EVENTS skal kunne laeses");
  assert.ok(documented && documented.size > 0, "§3-tabellen skal kunne laeses");
  const missing = [...known].filter((n) => !documented.has(n));
  assert.deepEqual(missing, [], "hvert KNOWN_EVENTS-navn skal have en raekke i ANALYTICS_STACK.md §3");
});

// --- #9081: tovejs-reglerne -------------------------------------------------

const set = (...names) => new Set(names);
function problems({ known = set(), posthogOnly = set(), documented = set(), frontend = [], server = [] } = {}) {
  return findCatalogProblems({
    known, posthogOnly, documented,
    frontendFiles: frontend.map((src, i) => ({ file: `f${i}.tsx`, src })),
    serverFiles: server.map((src, i) => ({ file: `s${i}.ts`, src })),
  });
}

test("doedt event: et navn i KNOWN_EVENTS uden kaldssted fejler (#9081)", () => {
  const got = problems({ known: set("a_used", "b_dead"), documented: set("a_used", "b_dead"), frontend: ['logEvent("a_used");'] });
  assert.equal(got.length, 1);
  assert.match(got[0], /b_dead .*fyres ingen steder/);
});

test("doedt event: et navn i POSTHOG_ONLY_EVENTS uden kaldssted fejler", () => {
  const got = problems({ posthogOnly: set("p_dead"), documented: set("p_dead") });
  assert.equal(got.length, 1);
  assert.match(got[0], /p_dead .*POSTHOG_ONLY_EVENTS.*doedt event/);
});

test("intern skrive-vej i logEvent.js (mirrorToPosthog/event_name) taeller som kaldssted", () => {
  const src = 'mirrorToPosthog("signup", {}, id); insert({ event_name: "signup" });';
  assert.deepEqual(problems({ known: set("signup"), documented: set("signup"), frontend: [src] }), []);
});

test("ternaer som foerste argument taeller begge grene som kaldssteder", () => {
  const src = 'logEvent(data.action === "promoted" ? "academy_promote" : "academy_demote", { riderId });';
  assert.deepEqual([...collectCalls(src, TERNARY_CALL_RE)].sort(), ["academy_demote", "academy_promote"]);
  const known = set("academy_promote", "academy_demote");
  assert.deepEqual(problems({ known, documented: known, frontend: [src] }), []);
});

test("et literal-navn foer et komma er ikke en ternaer (ingen falske kaldssteder)", () => {
  const src = 'logEvent("x_event", flag ? "not_an_event" : "neither");';
  assert.deepEqual([...collectCalls(src, TERNARY_CALL_RE)], []);
});

test("PostHog-only-kaldssted uden POSTHOG_ONLY_EVENTS og uden §3 giver to fejl", () => {
  const got = problems({ frontend: ['capturePosthogEvent("search_no_results", { surface });'] });
  assert.equal(got.length, 2);
  assert.ok(got.some((p) => /mangler i POSTHOG_ONLY_EVENTS/.test(p)));
  assert.ok(got.some((p) => /mangler en raekke/.test(p)));
});

test("PostHog-spejlingen af et KNOWN_EVENTS-navn kraever ikke POSTHOG_ONLY_EVENTS", () => {
  const src = 'logEvent("auction_view"); capturePosthogEvent("auction_view", {});';
  assert.deepEqual(problems({ known: set("auction_view"), documented: set("auction_view"), frontend: [src] }), []);
});

test("et navn maa ikke staa i begge kataloger", () => {
  const got = problems({ known: set("dup"), posthogOnly: set("dup"), documented: set("dup"), frontend: ['logEvent("dup");'] });
  assert.ok(got.some((p) => /baade i KNOWN_EVENTS og POSTHOG_ONLY_EVENTS/.test(p)));
});

test("server-milepael som konstant skal dokumenteres", () => {
  const src = 'export const FIRST_AUCTION_WON_EVENT = "first_auction_won"; captureServerEvent({ event: FIRST_AUCTION_WON_EVENT });';
  const got = problems({ server: [src] });
  assert.equal(got.length, 1);
  assert.match(got[0], /first_auction_won .*mangler en raekke/);
  assert.deepEqual(problems({ documented: set("first_auction_won"), server: [src] }), []);
});

test("extractFrozenList laeser POSTHOG_ONLY_EVENTS-blokken", () => {
  const src = 'export const POSTHOG_ONLY_EVENTS = Object.freeze([\n  // "kommentar"\n  "race_view_summary",\n]);';
  assert.deepEqual([...extractFrozenList(src, "POSTHOG_ONLY_EVENTS")], ["race_view_summary"]);
});

test("integration: hele guarden er groen paa det aegte repo (ingen doede events)", async () => {
  const { spawnSync } = await import("node:child_process");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-event-catalog.mjs");
  const run = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
});

test("capturePosthogEventWhenReady taeller som PostHog-only-kaldssted", () => {
  const src = 'capturePosthogEventWhenReady("route_not_found", { path_pattern });';
  assert.deepEqual(problems({ posthogOnly: set("route_not_found"), documented: set("route_not_found"), frontend: [src] }), []);
});
