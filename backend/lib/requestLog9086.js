// #9086 (del af #9073, ejer-beslutning 3/12): et referencenummer på hvert kald.
//
// Første trin alene:
//   1. Hvert HTTP-kald får et request-id (UUID, altid lavet på serveren).
//   2. Id'et sendes til klienten i svarhovedet `X-Request-Id`, sættes som
//      Sentry-tag `request_id` på kaldets fejl og står på hver linje, der skrives
//      under kaldet. Selve kaldet får KUN en linje, når det fejler (5xx) eller er
//      langsomt (SLOW_REQUEST_MS): Railways log-vagt læser højst 5.000 linjer pr.
//      deployment, og en linje pr. kald ville skubbe de rigtige fejl ud.
//   3. En lille logger (`logger9086`), som NYE filer kan bruge. Den får selv
//      request-id'et med, når den kaldes inde i et kald.
//
// De ca. 844 console-kald flyttes IKKE her; de tages lidt ad gangen (#9086).
//
// HVAD DER MÅ STÅ I LOGGEN (hård regel: hemmeligheder og persondata når aldrig en log)
// Kaldets loglinje er en hvidliste, ikke en sortliste. Den bærer KUN:
//   requestId · method · route (rutens skabelon, fx /api/races/:id) · status · ms
// Aldrig krop, hoveder, cookies, query-streng eller den rå sti. Stien udelades
// bevidst: den kan bære bruger-id'er, og en ukendt sti er tekst, klienten selv
// har skrevet. Skabelonen er kildekode og kan ikke bære persondata.
//
// Tre lag, så en fejl i ét ikke er nok til en læk:
//   a. Hvidlisten ovenfor (pino-http's egne req/res/err-serialisering er slået fra).
//   b. Feltnavne redigeres (authorization, cookie, password, token, email, body ...).
//   c. `scrubLogLine9086` på den FÆRDIGE linje: e-mails, Bearer-værdier og JWT'er
//      erstattes, uanset hvilket felt eller hvilken besked de stod i.
// Lag b og c er et sikkerhedsnet for moduler, der bruger `logger9086`. De er ikke
// en tilladelse til at logge hemmeligheder: en adgangskode i fri tekst kan intet
// mønster genkende.
//
// Testen `requestLog9086.test.js` sender et kald med kanariefugle i hvert af de
// forbudte steder og fejler, hvis én af dem når loggen.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import * as Sentry from "@sentry/node";
import pino from "pino";
import { pinoHttp } from "pino-http";

export const REQUEST_ID_HEADER = "X-Request-Id";
export const SENTRY_REQUEST_ID_TAG = "request_id";
export const REDACTED = "[redacted]";
/** Et kald, der tager mindst så længe, får en warn-linje, selv om det lykkedes. */
export const SLOW_REQUEST_MS = 2000;
const REQUEST_START = Symbol("requestStart9086");

const requestContext = new AsyncLocalStorage();

/** Det igangværende kalds request-id, eller `undefined` uden for et kald. */
export function currentRequestId9086() {
  return requestContext.getStore()?.requestId;
}

// ── Lag c: den færdige linje ────────────────────────────────────────────────
//
// Lineær tid med vilje. En e-mail-regex som /[\w.+-]+@[\w.-]+\.\w+/ er kvadratisk
// på en lang streng uden "@", og en loglinje kan bære tekst udefra. Derfor: ét
// gennemløb der klipper linjen i "ord" (en tegnklasse uden noget efter sig kan
// ikke backtracke), og et billigt opslag pr. ord.
const TOKEN_RE = /[A-Za-z0-9._%+@~/-]{6,}/g;
const BEARER_RE = /\bBearer {1,3}[A-Za-z0-9._~+/=-]{8,}/gi;
const NEEDS_SCRUB_RE = /@|%40|eyJ|bearer /i;

function scrubToken(token) {
  // JWT: tre base64url-dele. Supabases nøgler og spillernes sessioner har den form.
  const jwt = token.indexOf("eyJ");
  if (jwt !== -1) {
    const firstDot = token.indexOf(".", jwt);
    if (firstDot !== -1 && token.indexOf(".", firstDot + 1) !== -1) return "[jwt]";
  }
  // E-mail, også URL-kodet (%40) og inde i en forbindelsesstreng (bruger:kode@vært).
  let at = token.indexOf("@");
  let width = 1;
  if (at === -1) {
    at = token.toLowerCase().indexOf("%40");
    width = 3;
  }
  if (at > 0 && token.indexOf(".", at + width) !== -1) return "[email]";
  return token;
}

/**
 * Sidste port før loggen: erstatter e-mails, Bearer-værdier og JWT'er i en
 * færdig loglinje. Erstatningerne indeholder hverken anførselstegn eller
 * backslash, så en JSON-linje forbliver gyldig JSON.
 *
 * @param {string} line
 * @returns {string}
 */
export function scrubLogLine9086(line) {
  if (typeof line !== "string" || !NEEDS_SCRUB_RE.test(line)) return line;
  return line.replace(BEARER_RE, `Bearer ${REDACTED}`).replace(TOKEN_RE, scrubToken);
}

// ── Lag b: feltnavne ────────────────────────────────────────────────────────
//
// Egen gennemgang i stedet for pino's `redact`: den kostede ca. 40 µs pr. linje
// med jokertegn i to niveauer (målt 17/12, se PR #9485); denne koster under 1 µs
// på en almindelig linje. Nøgler sammenlignes uden store/små bogstaver og op til
// MAX_REDACT_DEPTH niveauer ned. Kun almindelige objekter og arrays gennemgås;
// en Error eller anden klasse står urørt (pino har sin egen err-serialisering).
const SENSITIVE_KEYS = new Set(
  [
    "authorization",
    "cookie",
    "cookies",
    "set-cookie",
    "password",
    "passwd",
    "token",
    "access_token",
    "refresh_token",
    "accesstoken",
    "refreshtoken",
    "id_token",
    "apikey",
    "api_key",
    "x-api-key",
    "secret",
    "client_secret",
    "email",
    "body",
    "headers",
  ].map((key) => key.toLowerCase()),
);
const MAX_REDACT_DEPTH = 4;

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function redactValue(value, depth) {
  if (Array.isArray(value)) {
    return depth >= MAX_REDACT_DEPTH ? "[dybt]" : value.map((item) => redactValue(item, depth + 1));
  }
  if (!isPlainObject(value)) return value;
  if (depth >= MAX_REDACT_DEPTH) return "[dybt]";
  const out = {};
  for (const key of Object.keys(value)) {
    out[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : redactValue(value[key], depth + 1);
  }
  return out;
}

/** Erstat følsomme felter (efter navn) i et logobjekt. Eksporteret til test. */
export function redactLogFields9086(object) {
  return redactValue(object, 0);
}

const LEVELS = new Set(["trace", "debug", "info", "warn", "error", "fatal", "silent"]);

/** En tastefejl i LOG_LEVEL må ikke vælte serveren ved opstart: ukendt → info. */
export function resolveLogLevel9086(raw) {
  const level = String(raw ?? "").trim().toLowerCase();
  return LEVELS.has(level) ? level : "info";
}

function scrubbingStream(getDestination) {
  return {
    write(line) {
      try {
        getDestination().write(scrubLogLine9086(line));
      } catch {
        // best-effort: en log der ikke kan skrives, må aldrig vælte et kald (og
        // en fejl her ville ramme Node's event-emitter, da linjen skrives i
        // svarets "finish").
      }
    },
  };
}

function stdoutDestination() {
  // Synkron som pino's egen standard og som console.log på en pipe: intet går
  // tabt ved process.exit(), og rækkefølgen mod de gamle console-linjer holder.
  const destination = pino.destination({ dest: 1, sync: true });
  destination.on("error", () => {}); // lukket stdout må ikke blive en uncaught exception
  return destination;
}

/**
 * Byg en rod-logger. Produktionskode bruger `logger9086()`; denne findes, så en
 * test kan give sin egen `stream` og læse præcis det, der ville nå loggen.
 *
 * Formatet er JSON pr. linje med `level` som tekst og beskeden i `message`.
 *
 * @param {{ stream?: { write(line: string): unknown }, level?: string }} [options]
 */
export function createLogger9086({ stream, level } = {}) {
  const getDestination = stream ? () => stream : () => rootDestination();
  return pino(
    {
      level: resolveLogLevel9086(level ?? process.env.LOG_LEVEL),
      base: undefined, // ingen pid/hostname: støj uden værdi i Railway
      messageKey: "message",
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }), log: redactLogFields9086 },
      // Hver linje skrevet inde i et kald får kaldets id med, uden at modulet
      // skal kende `req`. Et nyt objekt hver gang: pino skriver i det.
      mixin() {
        const requestId = currentRequestId9086();
        return requestId ? { requestId } : {};
      },
    },
    scrubbingStream(getDestination),
  );
}

let stdout;
let destinationOverride;
function rootDestination() {
  if (destinationOverride) return destinationOverride;
  stdout ??= stdoutDestination();
  return stdout;
}

/**
 * KUN til test: send rod-loggerens linjer (også fra moduler, der hentede deres
 * logger ved indlæsning, fx errorMiddleware) til `stream`. Linjerne er de samme,
 * som ville nå stdout, skrubber inklusive. Returnerer en funktion, der gendanner.
 *
 * @param {{ write(line: string): unknown }} stream
 */
export function captureRootLogForTest9086(stream) {
  const previous = destinationOverride;
  destinationOverride = stream;
  return () => {
    destinationOverride = previous;
  };
}

let rootLogger;
function getRootLogger() {
  rootLogger ??= createLogger9086();
  return rootLogger;
}

/**
 * Loggeren til nye filer:
 *
 *   import { logger9086 } from "./requestLog9086.js";
 *   const log = logger9086("mit-modul");
 *   log.info({ raceId }, "løb planlagt");
 *
 * Felter først, besked sidst. Inde i et kald kommer `requestId` selv med.
 * Log aldrig krop, tokens, cookies, e-mail eller Authorization.
 *
 * @param {string} moduleName
 */
export function logger9086(moduleName) {
  return getRootLogger().child({ module: moduleName });
}

// ── Sentry ──────────────────────────────────────────────────────────────────
//
// Sentrys http-instrumentering giver hvert kald sit eget isolation scope, så et
// tag sat her følger kaldets fejl og ingen andres. Har kaldet IKKE fået sit eget
// scope (Sentry slukket, eller instrumenteringen fejlede), er scopet det samme
// som ved modulets indlæsning. Så sættes intet: et tag dér ville klæbe til alle
// senere hændelser, også baggrundsjobs, og et forkert referencenummer er værre
// end intet.
const isolationScopeAtLoad = Sentry.getIsolationScope();

function tagSentryRequestId(requestId) {
  if (!Sentry.getClient()) return;
  const scope = Sentry.getIsolationScope();
  if (scope === isolationScopeAtLoad) return;
  scope.setTag(SENTRY_REQUEST_ID_TAG, requestId);
}

// ── Mellemleddet ────────────────────────────────────────────────────────────
const STATIC_SEGMENT_RE = /^[A-Za-z][A-Za-z_-]{0,39}$/;
const SIMPLE_ROUTE_RE = /^(\/:?[A-Za-z0-9_-]+)*\/?$/;

const pathSegments = (value) => String(value || "").split("?")[0].split("/").filter(Boolean);

/**
 * Rutens skabelon, fx `/api/races/:id/results`.
 *
 * `req.route.path` er kildekode og kan ikke bære persondata. Det kan stykket
 * foran (routerens mount-punkt) heller ikke, men Express gemmer det kun som den
 * RIGTIGE sti, og `req.baseUrl` er nulstillet, når en fejl er boblet ud af
 * routeren. Derfor tælles der baglæns: skabelonen har N led, så de sidste N led
 * af stien er rutens egne, og resten er mount-punktet. Led derfra, der ikke
 * ligner faste ord, maskeres, så et id eller en e-mail aldrig kan komme med.
 * Har skabelonen jokertegn, kan der ikke tælles; så bruges `req.baseUrl`.
 */
function routeTemplate(req) {
  const path = req.route?.path;
  if (path === undefined || path === null) return undefined;
  const own = typeof path === "string" ? path : Array.isArray(path) ? path.join("|") : String(path);
  let mount;
  if (typeof path === "string" && SIMPLE_ROUTE_RE.test(path)) {
    const all = pathSegments(req.originalUrl);
    mount = all.slice(0, Math.max(0, all.length - pathSegments(path).length));
  } else {
    mount = pathSegments(req.baseUrl);
  }
  const base = mount.map((segment) => `/${STATIC_SEGMENT_RE.test(segment) ? segment : ":param"}`).join("");
  return `${base}${own}`;
}

function isHealthCheck(req) {
  const url = req.originalUrl || req.url || "";
  return url === "/health" || url.startsWith("/health/") || url.startsWith("/health?");
}

function requestLine(req, res, values) {
  try {
    const line = {
      requestId: req.id,
      method: req.method,
      route: routeTemplate(req),
      status: res.statusCode,
      ms: values.ms,
    };
    // Kun "close" uden "finish": spilleren lukkede siden, eller forbindelsen døde.
    if (!res.writableFinished) line.aborted = true;
    return line;
  } catch {
    // best-effort: en linje med kun id'et er bedre end ingen; kaldet er allerede besvaret.
    return { requestId: req?.id };
  }
}

// Ingen svartid og intet id i beskeden: log-vagten grupperer på beskeden, og
// samme fejl skal lande i samme spand. Svartiden står i feltet `ms`.
function requestMessage(req, res) {
  try {
    const kind = res.statusCode >= 500 ? "request failed" : "slow request";
    return `${kind}: ${req.method} ${routeTemplate(req) ?? "(ingen rute)"} ${res.statusCode}`;
  } catch {
    // best-effort: beskeden er pynt; linjens felter bærer det vigtige.
    return "request";
  }
}

const dropped = () => undefined;

function exposeRequestIdHeader(res) {
  // API'et kaldes på tværs af domæner (cyclingzone.org → Railway). Uden denne
  // linje kan frontenden ikke læse X-Request-Id, og #9082 kan ikke vise nummeret.
  const current = res.getHeader("Access-Control-Expose-Headers");
  const names = current ? String(current).split(",").map((name) => name.trim()) : [];
  if (!names.some((name) => name.toLowerCase() === REQUEST_ID_HEADER.toLowerCase())) {
    names.push(REQUEST_ID_HEADER);
  }
  res.setHeader("Access-Control-Expose-Headers", names.filter(Boolean).join(", "));
}

/**
 * Express-mellemled: giver kaldet et id, sætter svarhovedet og Sentry-tagget, og
 * skriver én linje, når svaret er sendt, men kun for 5xx (error) og for kald på
 * mindst `slowMs` (warn). Alt andet er tavst. Monteres tidligt i server.js.
 *
 * Id'et laves ALTID på serveren. Et `X-Request-Id` fra klienten bruges ikke: det
 * er tekst udefra, og to kald må ikke kunne dele nummer.
 *
 * Helbredstjek (/health*) får id og svarhoved, men ingen loglinje: de rammes
 * hvert par sekunder og ville drukne resten.
 *
 * Best-effort som #8101: mellemleddet må aldrig kunne vælte et kald.
 *
 * @param {{
 *   logger?: import("pino").Logger,
 *   generateId?: () => string,
 *   tagSentry?: (requestId: string) => void,
 *   slowMs?: number,
 * }} [options]
 */
export function createRequestLogMiddleware9086({
  logger = getRootLogger(),
  generateId = randomUUID,
  tagSentry = tagSentryRequestId,
  slowMs = SLOW_REQUEST_MS,
} = {}) {
  const levelFor = (_req, res, err) => {
    if (err || res.statusCode >= 500) return "error";
    const started = res[REQUEST_START];
    return typeof started === "number" && performance.now() - started >= slowMs ? "warn" : "silent";
  };

  const httpLogger = pinoHttp({
    logger,
    // Linjen skrives med en logger uden req/res bundet (quietResLogger), og
    // pino-http's egen serialisering af req, res og err er slået helt fra, så en
    // ændret indstilling her ikke kan lække hoveder eller query-streng.
    quietReqLogger: false,
    quietResLogger: true,
    serializers: { req: dropped, res: dropped, err: dropped },
    // Uden dette bygger pino-http et fuldt kopiobjekt af req (alle hoveder) pr.
    // kald, før vores serialisering smider det væk: ca. 40 µs spildt (målt 17/12).
    wrapSerializers: false,
    customAttributeKeys: { responseTime: "ms" },
    autoLogging: { ignore: isHealthCheck },
    customLogLevel: levelFor,
    customSuccessObject: (req, res, values) => requestLine(req, res, values),
    customErrorObject: (req, res, _err, values) => requestLine(req, res, values),
    customSuccessMessage: (req, res) => requestMessage(req, res),
    customErrorMessage: (req, res) => requestMessage(req, res),
  });

  return function requestLogMiddleware9086(req, res, next) {
    let store;
    try {
      res[REQUEST_START] = performance.now();
      const requestId = generateId();
      req.id = requestId;
      res.setHeader(REQUEST_ID_HEADER, requestId);
      exposeRequestIdHeader(res);
      store = { requestId };
    } catch {
      // best-effort: intet id og ingen linje, men kaldet fortsætter uændret (#8101-mønstret).
      next();
      return;
    }
    try {
      tagSentry(store.requestId);
    } catch {
      // best-effort: Sentry må aldrig koste kaldet sit id eller sit svar
    }
    requestContext.run(store, () => {
      try {
        httpLogger(req, res);
      } catch {
        // best-effort: samme begrundelse
      }
      next();
    });
  };
}
