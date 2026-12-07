#!/usr/bin/env node
// Event-katalog-guard (#5048) - hvert player_events-navn skal staa BEGGE steder.
//
// Problemet den loeser: `player_events` er den eneste kilde til produkt-tragten,
// men navnene er indtil nu kun defineret paa kaldsstedet. KNOWN_EVENTS i
// frontend/src/lib/logEvent.js driver Detector E's "deployed feature med 0
// brugere"-alarm, og docs/ANALYTICS_STACK.md §3 er den menneskelaesbare
// definition (hvad eventet betyder, om det er consent-gated). Et event der kun
// findes paa kaldsstedet er baade canary-blindt og udokumenteret - praecis den
// tilstand #1669 skulle rydde op i, og som kom igen med academy_*, facility_*,
// staff_*, training_*_week_plan_set og feature_rider_*_tab_opened.
//
// Hvad den scanner:
//   1. frontend/src/** (.js/.jsx/.ts/.tsx; #9081 tilfoejede .ts/.tsx, som foer
//      var usynlige) - logEvent("navn", ...) og logFirstEvent("navn", ...) med et
//      LITERAL navn. Dynamiske navne (variabler, template-strenge) kan ikke
//      verificeres statisk og springes over. Testfiler springes over.
//   2. PostHog-only-events (#9081): capturePosthogEvent("navn") og
//      capture("navn") i frontend, plus listen POSTHOG_ONLY_EVENTS i
//      frontend/src/lib/posthogCapture.ts. De skrives aldrig til player_events.
//   3. Server-events: event_name: "..." i backend/lib/billingCheckout.js og
//      backend/lib/aluntaWebhook.js, og navne-konstanter `XXX_EVENT = "navn"`
//      i backend/lib/** (server-side PostHog-milepaele, #6278/#9081).
//
// Regler:
//   FEJL   et event-navn i koden staar HVERKEN i KNOWN_EVENTS eller i §3.
//          Saa er det usynligt for alle andre end den der skrev det.
//   FEJL   et navn i KNOWN_EVENTS uden en raekke i §3. Tabellen skal vaere komplet.
//   FEJL   et server-event uden en raekke i §3 (de gaar aldrig gennem logEvent.js,
//          og hoerer derfor ikke hjemme i KNOWN_EVENTS).
//   FEJL   et event der fyrer og er dokumenteret i §3, men mangler i
//          KNOWN_EVENTS. Det er canary-blindt: Detector E ville ikke opdage at
//          stroemmen toerrede ud. Var en ADVARSEL saa laenge 16 saadanne stod
//          som gaeld; de kom alle ind i KNOWN_EVENTS i #5369, saa reglen fra
//          ANALYTICS_STACK §3 ("en raekke her OG et navn i KNOWN_EVENTS") nu
//          kan haandhaeves. Et event der bevidst staar paa 0 hoerer hjemme i
//          WHITELIST_ZERO_IMPRESSION_EVENTS (audit-feature-liveness.js), ikke
//          uden for KNOWN_EVENTS.
//   FEJL   (#9081) et navn i KNOWN_EVENTS eller POSTHOG_ONLY_EVENTS uden et
//          eneste kaldssted i koden. Det er et DOEDT event: kataloget lover en
//          maaling, der aldrig sker (onboarding_first_bid_recommendation_clicked
//          doede saadan i #8316 og stod paa 0 i ugevis uden at nogen opdagede det).
//   FEJL   (#9081) et PostHog-only-event i koden, der hverken staar i
//          POSTHOG_ONLY_EVENTS eller KNOWN_EVENTS, eller som mangler i §3.
//
// KOERES AF: ci.yml (jobbet frontend-build, et required check),
// scripts/preflight-pr.ps1 og `npm run check:event-catalog`.
//
// BRUG:
//   node scripts/check-event-catalog.mjs
//
// EXIT-CODES:
//   0 = kataloget er komplet
//   1 = mindst ét event mangler et sted (eller en kildefil kunne ikke laeses)

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG_EVENT_FILE = path.join(ROOT, "frontend", "src", "lib", "logEvent.js");
const POSTHOG_CAPTURE_FILE = path.join(ROOT, "frontend", "src", "lib", "posthogCapture.ts");
const FRONTEND_SRC = path.join(ROOT, "frontend", "src");
const BACKEND_LIB = path.join(ROOT, "backend", "lib");
const DOC_FILE = path.join(ROOT, "docs", "ANALYTICS_STACK.md");
const SERVER_FILES = [
  path.join(ROOT, "backend", "lib", "billingCheckout.js"),
  path.join(ROOT, "backend", "lib", "aluntaWebhook.js"),
];

// Kaldssteder der skriver et event til player_events (+ PostHog-spejlingen).
export const CALL_RE = /\blog(?:First)?Event\(\s*["']([a-z0-9_]+)["']/g;
// Ternaer som foerste argument: logEvent(x ? "academy_promote" : "academy_demote", ...).
export const TERNARY_CALL_RE = /\blog(?:First)?Event\(\s*[^,();]{1,120}?\?\s*["']([a-z0-9_]+)["']\s*:\s*["']([a-z0-9_]+)["']/g;
// Kaldssteder inde i logEvent.js der ikke gaar gennem logEvent() (signup-flushen).
export const INTERNAL_RE = /\b(?:mirrorToPosthog\(\s*|event_name:\s*)["']([a-z0-9_]+)["']/g;
// PostHog-only kaldssteder (#9081). `capture(` daekker dashboardCardEvents.ts'
// lokale callback; `$`-events (fx $pageview) matcher ikke [a-z0-9_] og er PostHogs egne.
export const POSTHOG_CALL_RE = /\b(?:capturePosthogEventWhenReady|capturePosthogEvent|capture)\(\s*["']([a-z0-9_]+)["']/g;
export const SERVER_RE = /event_name:\s*["']([a-z0-9_]+)["']/g;
// Server-side PostHog-milepaele navngives som konstanter (FIRST_RACE_WITH_OWN_SQUAD_EVENT).
export const SERVER_CONST_RE = /\b[A-Z][A-Z0-9_]*_EVENT\s*=\s*["']([a-z0-9_]+)["']/g;

// KNOWN_EVENTS laeses som tekst i stedet for via import: logEvent.js importerer
// ./supabase, som kraever Vite-env. Blokken er en frosset array-literal, saa en
// simpel udtraekning er baade tilstraekkelig og robust.
//
// Kommentarer strippes FOER navnene laeses (#5369): blokken er taet kommenteret,
// og en kommentar der citerer et ord ("arrived", "no_effect", "deferred" ved
// app_version_reload) blev ellers laest som et event. Event-navne er [a-z0-9_],
// saa en `//` kan aldrig staa inde i et navn - strippet er tabsfrit.
// backend/scripts/audit-feature-liveness.js (Detector E) laeser samme blok og
// stripper paa samme maade; aendres formen her, skal den aendres der.
export function extractFrozenList(source, marker) {
  const start = source.indexOf(`${marker} = Object.freeze([`);
  if (start === -1) return null;
  const code = source
    .slice(start)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const end = code.indexOf("]);");
  if (end === -1) return null;
  const block = code.slice(0, end);
  return new Set([...block.matchAll(/["']([a-z0-9_]+)["']/g)].map((m) => m[1]));
}

export function extractKnownEvents(source) {
  return extractFrozenList(source, "KNOWN_EVENTS");
}

// §3-tabellen: hver raekke starter med `| \`event_name\` |`. Vi laeser kun
// event-navnet, saa resten af raekken kan aendres frit uden at bryde guarden.
export function extractDocumentedEvents(markdown) {
  const section = markdown.split(/^##\s+3\./m)[1];
  if (section === undefined) return null;
  const body = section.split(/^##\s+/m)[0];
  return new Set([...body.matchAll(/^\|\s*`([a-z0-9_]+)`\s*\|/gm)].map((m) => m[1]));
}

export function collectCalls(source, re) {
  const found = new Set();
  for (const m of source.matchAll(re)) {
    for (const name of m.slice(1)) if (name) found.add(name);
  }
  return found;
}

/**
 * Den rene regel-motor. Tager allerede indlaeste kilder og returnerer en liste
 * af problemer (tom = kataloget er i sync). Testbar uden filsystem.
 *
 * @param {object} input
 * @param {Set<string>} input.known          KNOWN_EVENTS
 * @param {Set<string>} input.posthogOnly    POSTHOG_ONLY_EVENTS
 * @param {Set<string>} input.documented     §3-raekker
 * @param {Array<{file: string, src: string}>} input.frontendFiles  ikke-test-kilder (logEvent.js inkl.)
 * @param {Array<{file: string, src: string}>} input.serverFiles    backend-kilder
 */
export function findCatalogProblems({ known, posthogOnly, documented, frontendFiles, serverFiles }) {
  const problems = [];
  const logCalls = new Map(); // navn -> foerste fil
  const posthogCalls = new Map();
  const fired = new Set(); // alle navne med mindst et kaldssted

  const remember = (map, name, file) => {
    if (!map.has(name)) map.set(name, file);
    fired.add(name);
  };

  for (const { file, src } of frontendFiles) {
    for (const name of collectCalls(src, CALL_RE)) remember(logCalls, name, file);
    for (const name of collectCalls(src, TERNARY_CALL_RE)) remember(logCalls, name, file);
    for (const name of collectCalls(src, INTERNAL_RE)) fired.add(name);
    for (const name of collectCalls(src, POSTHOG_CALL_RE)) remember(posthogCalls, name, file);
  }

  // 1. logEvent-kaldssteder.
  for (const [name, file] of logCalls) {
    if (!known.has(name) && !documented.has(name)) {
      problems.push(`${name} (${file}) staar hverken i KNOWN_EVENTS eller i docs/ANALYTICS_STACK.md §3`);
    } else if (!documented.has(name)) {
      problems.push(`${name} (${file}) mangler en raekke i docs/ANALYTICS_STACK.md §3`);
    } else if (!known.has(name)) {
      problems.push(`${name} (${file}) mangler i KNOWN_EVENTS i frontend/src/lib/logEvent.js (canary-blindt: Detector E opdager ikke hvis det toerrer ud)`);
    }
  }

  // 2. PostHog-only-kaldssteder.
  for (const [name, file] of posthogCalls) {
    if (known.has(name)) continue; // spejlingen i logEvent.js bruger capturePosthogEvent(name, ...)
    if (!posthogOnly.has(name)) {
      problems.push(`${name} (${file}) sendes kun til PostHog, men mangler i POSTHOG_ONLY_EVENTS i frontend/src/lib/posthogCapture.ts`);
    }
    if (!documented.has(name)) {
      problems.push(`${name} (${file}) mangler en raekke i docs/ANALYTICS_STACK.md §3`);
    }
  }

  // 3. Server-events.
  for (const { file, src } of serverFiles) {
    for (const name of new Set([...collectCalls(src, SERVER_RE), ...collectCalls(src, SERVER_CONST_RE)])) {
      fired.add(name);
      if (!documented.has(name)) problems.push(`${name} (${file}) mangler en raekke i docs/ANALYTICS_STACK.md §3`);
    }
  }

  // 4. Katalog uden dokumentation.
  for (const name of known) {
    if (!documented.has(name)) problems.push(`${name} staar i KNOWN_EVENTS, men mangler en raekke i docs/ANALYTICS_STACK.md §3`);
  }
  for (const name of posthogOnly) {
    if (!documented.has(name)) problems.push(`${name} staar i POSTHOG_ONLY_EVENTS, men mangler en raekke i docs/ANALYTICS_STACK.md §3`);
    if (known.has(name)) problems.push(`${name} staar baade i KNOWN_EVENTS og POSTHOG_ONLY_EVENTS; et event har én skrive-vej`);
  }

  // 5. Doede events (#9081): kataloget lover en maaling, koden sender den aldrig.
  for (const name of known) {
    if (!fired.has(name)) problems.push(`${name} staar i KNOWN_EVENTS, men fyres ingen steder i koden (doedt event: genindfoer kaldsstedet eller flyt navnet til "Historiske navne" i §3)`);
  }
  for (const name of posthogOnly) {
    if (!fired.has(name)) problems.push(`${name} staar i POSTHOG_ONLY_EVENTS, men fyres ingen steder i koden (doedt event)`);
  }

  return problems.sort();
}

const SOURCE_RE = /\.(js|jsx|ts|tsx|mjs)$/;
const TEST_RE = /\.test\.(js|jsx|ts|tsx|mjs)$|\.spec\.(js|jsx|ts|tsx)$/;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "__fixtures__" || entry === "__tests__") continue;
      walk(full, out);
    } else if (SOURCE_RE.test(entry) && !TEST_RE.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function read(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

const rel = (file) => path.relative(ROOT, file).replace(/\\/g, "/");

function loadSources(files) {
  const out = [];
  for (const file of files) {
    const src = read(file);
    if (src !== null) out.push({ file: rel(file), src });
  }
  return out;
}

function main() {
  const logEventSource = read(LOG_EVENT_FILE);
  if (logEventSource === null) {
    console.error(`Kunne ikke laese ${rel(LOG_EVENT_FILE)}.`);
    return 1;
  }
  const known = extractKnownEvents(logEventSource);
  if (!known) {
    console.error("Fandt ikke KNOWN_EVENTS-blokken i logEvent.js. Er den omdoebt, skal denne guard opdateres.");
    return 1;
  }
  const posthogSource = read(POSTHOG_CAPTURE_FILE);
  const posthogOnly = posthogSource === null ? null : extractFrozenList(posthogSource, "POSTHOG_ONLY_EVENTS");
  if (!posthogOnly) {
    console.error("Fandt ikke POSTHOG_ONLY_EVENTS-blokken i posthogCapture.ts. Er den omdoebt, skal denne guard opdateres.");
    return 1;
  }

  const doc = read(DOC_FILE);
  if (doc === null) {
    console.error(`Kunne ikke laese ${rel(DOC_FILE)}. Event-kataloget er SSOT for §3.`);
    return 1;
  }
  const documented = extractDocumentedEvents(doc);
  if (!documented) {
    console.error("Fandt ikke sektion '## 3.' i docs/ANALYTICS_STACK.md. Er den omnummereret, skal denne guard opdateres.");
    return 1;
  }

  const frontendFiles = loadSources(walk(FRONTEND_SRC).filter((f) => f !== POSTHOG_CAPTURE_FILE));
  // Kun backend-filer der faktisk sender til PostHog: motorens egne *_EVENT-
  // konstanter (grupetto_saved, stage_plan_leg ...) er loebshaendelser, ikke analytics.
  const serverFiles = loadSources([...new Set([...SERVER_FILES, ...walk(BACKEND_LIB)])])
    .filter(({ file, src }) => SERVER_FILES.some((f) => rel(f) === file) || /captureServerEvent/.test(src));
  const problems = findCatalogProblems({ known, posthogOnly, documented, frontendFiles, serverFiles });

  if (problems.length > 0) {
    console.error("Event-katalog ude af sync:");
    for (const p of problems) console.error(`  - ${p}`);
    console.error("\nEt nyt event kraever en raekke i ANALYTICS_STACK.md §3 og et navn i KNOWN_EVENTS (player_events) eller POSTHOG_ONLY_EVENTS (kun PostHog).");
    console.error("Et navn i et katalog skal ogsaa fyres et sted i koden; et fjernet kaldssted betyder et doedt event.");
    return 1;
  }

  console.log(`Event-katalog OK: ${known.size} i KNOWN_EVENTS, ${posthogOnly.size} i POSTHOG_ONLY_EVENTS, ${documented.size} dokumenterede, ingen doede events.`);
  return 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main());
