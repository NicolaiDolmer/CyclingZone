// #9086 — referencenummer pr. kald, og intet hemmeligt eller personligt i loggen.
//
// Testen rejser en rigtig Express-app på port 0 med samme kæde som server.js
// (request-log → cors → json-parser → routere → errorMiddleware) og læser PRÆCIS
// de linjer, loggeren ville skrive til stdout. Ingen mocks af pino, pino-http,
// express eller errorMiddleware: det er produktionskoden, der måles.
//
// Kanariefuglene: hver hemmelighed og hver e-mail i kaldene bærer mærket
// CANARY_MARK (eller "hunter2"). Testen fejler, hvis mærket nogensinde står i en
// loglinje, uanset om det kom ind via krop, Authorization, cookie, query, sti,
// et klient-sendt X-Request-Id eller en fejltekst.

import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { STATUS_CODES } from "node:http";
import express from "express";
import cors from "cors";
import * as Sentry from "@sentry/node";

import {
  REQUEST_ID_HEADER,
  SENTRY_REQUEST_ID_TAG,
  captureRootLogForTest9086,
  createLogger9086,
  createRequestLogMiddleware9086,
  currentRequestId9086,
  logger9086,
  resolveLogLevel9086,
  scrubLogLine9086,
} from "./requestLog9086.js";
import { errorMiddleware, serverErrorTextForLog } from "./errorMiddleware.js";
import { aggregate, classifyLine, computeFindings, loadThresholds } from "../../scripts/ops/railway-log-watch.mjs";

const CANARY_MARK = "canary9086";
const PASSWORD = `hunter2-${CANARY_MARK}-Pw!`;
const EMAIL = `${CANARY_MARK}.player@example.com`;
const OPAQUE_TOKEN = `tok_${CANARY_MARK}_opaque`;
const JWT = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.${CANARY_MARK}sig`;
const COOKIE = `sb-access-token=${CANARY_MARK}cookie; theme=dark`;
const API_KEY = `key_${CANARY_MARK}`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REQUEST_LINE_KEYS = new Set(["level", "time", "requestId", "method", "route", "status", "ms", "message", "aborted"]);

function createError(status, message) {
  const err = new Error(message || STATUS_CODES[status]);
  err.status = status;
  err.statusCode = status;
  err.expose = status < 500;
  return err;
}

let restoreRootLog = () => {};
afterEach(() => restoreRootLog());

/**
 * En app med samme rækkefølge som server.js. Alt, hvad rod-loggeren skriver
 * (kaldslinjer, errorMiddleware, route-loggen), lander i `lines` i stedet for stdout.
 * `slowMs: 0` gør hvert kald "langsomt", så ALLE kald får en kaldslinje, og
 * kanarietesten dermed også dækker de linjer, prod kun skriver ved fejl.
 */
function buildApp({ slowMs } = {}) {
  const lines = [];
  restoreRootLog = captureRootLogForTest9086({ write: (line) => lines.push(line) });
  const log = logger9086("test-route");

  const app = express();
  app.set("query parser", "simple");
  app.use(createRequestLogMiddleware9086(slowMs === undefined ? {} : { slowMs }));
  app.use(cors({ origin: (_origin, cb) => cb(null, true), credentials: true }));
  app.use(express.json({ limit: "10kb" }));

  const api = express.Router();
  // En skødesløs route, der logger alt det, ingen må logge. Lag b og c skal tage det.
  api.post("/login", (req, res) => {
    log.info(
      {
        email: req.body.email,
        password: req.body.password,
        token: req.body.token,
        headers: req.headers,
        body: req.body,
        cookie: req.headers.cookie,
        nested: {
          authorization: req.headers.authorization,
          user: { email: req.body.email, password: req.body.password, token: req.body.token },
        },
      },
      `login attempt for ${req.body.email} with ${req.headers.authorization}`,
    );
    res.json({ ok: true, requestId: currentRequestId9086() });
  });
  api.get("/riders/:id", (_req, res) => res.status(404).json({ error: "Not found" }));
  api.get("/slow/:id", async (_req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    res.json({ ok: true });
  });
  // JSON.parse inde i en route: Node citerer input i beskeden → 500.
  api.post("/parse", (req, _res) => {
    JSON.parse(req.body.raw);
  });
  // Postgres-agtig fejl, der citerer klientens input → 500.
  api.get("/db/:id", (req) => {
    throw new Error(`invalid input syntax for type uuid: "${req.params.id}"`);
  });
  // Klientvendt 4xx med e-mail i beskeden (lag c skal tage e-mailen).
  api.get("/invite/:email", (req) => {
    throw createError(409, `Already invited: ${req.params.email}`);
  });
  app.use("/api", api);

  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.use(errorMiddleware);
  return { app, lines };
}

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

/** Linjerne skrives i "finish"; vent til de er der. */
async function waitForLines(lines, count) {
  for (let i = 0; i < 100 && lines.length < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const parse = (lines) => lines.map((line) => JSON.parse(line));

function assertNoCanary(lines) {
  assert.ok(lines.length > 0, "testen skal se loglinjer, ellers beviser den intet");
  for (const line of lines) {
    const lower = line.toLowerCase();
    for (const needle of [CANARY_MARK, "hunter2", "example.com", "%40"]) {
      assert.ok(!lower.includes(needle), `"${needle}" nåede loggen:\n${line}`);
    }
  }
}

test("kanariefugle i krop, Authorization, cookie, query, sti og fejltekst når aldrig loggen", async () => {
  const { app, lines } = buildApp({ slowMs: 0 });
  const responses = await withServer(app, async (base) => {
    const sensitiveHeaders = {
      authorization: `Bearer ${JWT}`,
      cookie: COOKIE,
      "x-api-key": API_KEY,
      "x-request-id": `client-${CANARY_MARK}`,
    };
    const query = `?token=${OPAQUE_TOKEN}&email=${encodeURIComponent(EMAIL)}&password=${encodeURIComponent(PASSWORD)}`;
    const sent = [
      // 200: skødesløs logning af krop, hoveder og cookie.
      fetch(`${base}/api/login${query}`, {
        method: "POST",
        headers: { ...sensitiveHeaders, "content-type": "application/json" },
        body: JSON.stringify({ email: EMAIL, password: PASSWORD, token: OPAQUE_TOKEN }),
      }),
      // 404 fra en route: e-mail i stien og hemmeligheder i query.
      fetch(`${base}/api/riders/${encodeURIComponent(EMAIL)}${query}`, { headers: sensitiveHeaders }),
      // 400 fra body-parser: defekt JSON, som Node citerer i fejlteksten.
      fetch(`${base}/api/login`, {
        method: "POST",
        headers: { ...sensitiveHeaders, "content-type": "application/json" },
        body: PASSWORD,
      }),
      // 500: JSON.parse inde i en route citerer adgangskoden.
      fetch(`${base}/api/parse`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ raw: PASSWORD }),
      }),
      // 500: databasefejl, der citerer stien (e-mail som id).
      fetch(`${base}/api/db/${encodeURIComponent(EMAIL)}`),
      // 409: klientvendt fejltekst med e-mail.
      fetch(`${base}/api/invite/${encodeURIComponent(EMAIL)}`),
      // Sti, der ikke kan afkodes (Express 5 svarer 404; en URIError ville citere stien).
      fetch(`${base}/api/riders/%E0%A4%A${CANARY_MARK}`),
      // 404 uden rute: e-mail og token i en ukendt sti.
      fetch(`${base}/${encodeURIComponent(EMAIL)}/${OPAQUE_TOKEN}${query}`, { headers: sensitiveHeaders }),
    ];
    const results = await Promise.all(sent);
    await Promise.all(results.map((res) => res.arrayBuffer()));
    return results;
  });

  assert.deepEqual(
    responses.map((res) => res.status),
    [200, 404, 400, 500, 500, 409, 404, 404],
  );
  // 8 kald → 8 kaldslinjer, plus route-loggen og de 4 fejl fra errorMiddleware.
  await waitForLines(lines, 8 + 1 + 4);
  assertNoCanary(lines);

  const entries = parse(lines);
  const requestLines = entries.filter((entry) => "method" in entry && "status" in entry && "ms" in entry);
  assert.equal(requestLines.length, 8);
  for (const entry of requestLines) {
    for (const key of Object.keys(entry)) {
      assert.ok(REQUEST_LINE_KEYS.has(key), `uventet felt "${key}" på kaldslinjen: ${JSON.stringify(entry)}`);
    }
  }
  // Rutens skabelon, ikke den rigtige sti.
  assert.ok(requestLines.some((entry) => entry.route === "/api/riders/:id" && entry.status === 404));
  assert.ok(requestLines.some((entry) => entry.route === "/api/db/:id" && entry.status === 500 && entry.level === "error"));
  assert.ok(requestLines.some((entry) => entry.route === undefined && entry.status === 404));

  // Lag b tog felterne, lag c tog e-mail og Bearer i beskeden.
  const routeLine = entries.find((entry) => entry.module === "test-route");
  assert.ok(routeLine, "route-loggen mangler");
  for (const key of ["email", "password", "token", "headers", "body", "cookie"]) {
    assert.equal(routeLine[key], "[redacted]", `${key} blev ikke redigeret`);
  }
  assert.equal(routeLine.nested.authorization, "[redacted]");
  for (const key of ["email", "password", "token"]) {
    assert.equal(routeLine.nested.user[key], "[redacted]", `nested.user.${key} blev ikke redigeret`);
  }
  assert.match(routeLine.message, /login attempt for \[email\] with Bearer \[redacted\]/);
});

test("hvert kald får sit eget id: på linjen, i svarhovedet og i errorMiddleware-loggen", async () => {
  const { app, lines } = buildApp({ slowMs: 0 });
  const responses = await withServer(app, async (base) => {
    const results = await Promise.all([
      fetch(`${base}/api/riders/1`, { headers: { "x-request-id": "fra-klienten" } }),
      fetch(`${base}/api/riders/2`, { headers: { origin: "https://cyclingzone.org" } }),
      fetch(`${base}/api/db/3`),
      fetch(`${base}/api/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    ]);
    await Promise.all(results.map((res) => res.arrayBuffer()));
    return results;
  });
  await waitForLines(lines, 4 + 1 + 1);

  const ids = responses.map((res) => res.headers.get(REQUEST_ID_HEADER));
  for (const id of ids) assert.match(id, UUID_RE);
  assert.equal(new Set(ids).size, ids.length, "to kald fik samme nummer");
  assert.ok(!ids.includes("fra-klienten"), "et klient-sendt X-Request-Id må ikke bruges");

  // Frontenden ligger på et andet domæne: hovedet skal være læsbart efter cors.
  for (const res of responses) {
    const exposed = (res.headers.get("access-control-expose-headers") || "").toLowerCase();
    assert.ok(exposed.split(/\s*,\s*/).includes("x-request-id"), `ikke eksponeret: "${exposed}"`);
  }

  const entries = parse(lines);
  for (const id of ids) {
    const forId = entries.filter((entry) => entry.requestId === id);
    assert.equal(forId.filter((entry) => "ms" in entry).length, 1, `præcis én kaldslinje for ${id}`);
  }
  // 500-linjen fra errorMiddleware bærer selv kaldets id (via AsyncLocalStorage).
  const unhandled = entries.find((entry) => entry.module === "express" && entry.level === "error");
  assert.equal(unhandled.requestId, ids[2]);
  assert.equal(unhandled.errorType, "Error");
  assert.equal(unhandled.message, '[express] unhandled error: invalid input syntax for type uuid: "…"');
  // Route-loggen bærer også id'et, uden at routen kender req.
  const routeLine = entries.find((entry) => entry.module === "test-route");
  assert.equal(routeLine.requestId, ids[3]);
});

test("i prod er hurtige, gode kald tavse; kun 5xx og langsomme kald får en linje, uden svartid i beskeden", async () => {
  const { app, lines } = buildApp({ slowMs: 40 });
  const responses = await withServer(app, async (base) => {
    const results = [];
    // Sekventielt, så rækkefølgen af linjerne er kendt.
    for (const path of ["/api/riders/1", "/api/riders/2", "/api/db/3", "/api/slow/4"]) {
      const res = await fetch(`${base}${path}`);
      await res.arrayBuffer();
      results.push(res);
    }
    return results;
  });
  assert.deepEqual(responses.map((res) => res.status), [404, 404, 500, 200]);
  for (const res of responses) assert.match(res.headers.get(REQUEST_ID_HEADER), UUID_RE);
  await waitForLines(lines, 3);
  await new Promise((resolve) => setTimeout(resolve, 30));

  const requestLines = parse(lines).filter((entry) => "ms" in entry);
  assert.deepEqual(
    requestLines.map((entry) => [entry.level, entry.message, entry.route, entry.status]),
    [
      ["error", "request failed: GET /api/db/:id 500", "/api/db/:id", 500],
      ["warn", "slow request: GET /api/slow/:id 200", "/api/slow/:id", 200],
    ],
  );
  assert.ok(requestLines[1].ms >= 40);
  for (const entry of requestLines) assert.doesNotMatch(entry.message, /\d+\s*ms/);
  // Ingen linje for de to hurtige 404'ere: kun errorMiddleware-linjen for 500'en derudover.
  assert.equal(lines.length, 3);
});

test("log-vagten (railway-log-watch classifyLine) ser loggerens rigtige linjer: [express] bider, ens fejl i én spand", async () => {
  const { app, lines } = buildApp();
  await withServer(app, async (base) => {
    // Fire ens 500'ere med forskelligt id og svartid, én 4xx, og 20 gode kald.
    for (const id of ["a1", "b22", "c333", "d4444"]) {
      await (await fetch(`${base}/api/db/${id}`)).arrayBuffer();
    }
    await (await fetch(`${base}/api/invite/x`)).arrayBuffer();
    for (let i = 0; i < 20; i += 1) await (await fetch(`${base}/api/riders/${i}`)).arrayBuffer();
  });
  await waitForLines(lines, 4 * 2 + 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(lines.length, 9, "gode kald må ikke bruge af vagtens linjeloft");

  // Railway læser JSON-linjen; vagten får `message` og `level` (antagelse, se PR #9485).
  const entries = lines.map((line) => JSON.parse(line));
  const classified = entries.map((entry) => classifyLine({ message: entry.message, level: entry.level }));
  assert.ok(classified.every(Boolean), "hver linje skal være et signal for vagten");

  const rows = aggregate(entries.map((entry) => ({ message: entry.message, level: entry.level })));
  const express500 = rows.filter((row) => row.tag === "express" && row.bucket.startsWith("unhandled error"));
  assert.equal(express500.length, 1, `fire ens fejl skal være én spand: ${JSON.stringify(rows)}`);
  assert.equal(express500[0].cnt, 4);
  assert.ok(rows.some((row) => row.tag === "express" && row.bucket.startsWith("client error 409") && row.cnt === 1));
  const failed = rows.filter((row) => row.tag === "(untagged)");
  assert.deepEqual(failed.map((row) => [row.bucket, row.cnt]), [["request failed: GET /api/db/:id 500", 4]]);

  const findings = computeFindings(rows, [], loadThresholds());
  assert.ok(
    findings.spikes.some((spike) => spike.tag === "express" && spike.cnt === 4),
    `vagten skal alarmere på [express] (nul tolerance): ${JSON.stringify(findings.spikes)}`,
  );
});

test("helbredstjek får id, men ingen loglinje", async () => {
  const { app, lines } = buildApp();
  const res = await withServer(app, (base) => fetch(`${base}/health`));
  await res.arrayBuffer();
  assert.match(res.headers.get(REQUEST_ID_HEADER), UUID_RE);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(lines, []);
});

test("uden for et kald er der intet id, og loggeren virker stadig", () => {
  const lines = [];
  const logger = createLogger9086({ stream: { write: (line) => lines.push(line) }, level: "info" });
  assert.equal(currentRequestId9086(), undefined);
  logger.child({ module: "cron" }).info({ raceId: 7 }, "tick");
  const [entry] = parse(lines);
  assert.equal(entry.requestId, undefined);
  assert.equal(entry.level, "info");
  assert.equal(entry.message, "tick");
  assert.equal(entry.module, "cron");
  assert.equal(entry.raceId, 7);
});

test("mellemleddet vælter aldrig et kald, selv når id, Sentry eller loggeren fejler", async () => {
  const brokenLogger = createLogger9086({
    stream: {
      write() {
        throw new Error("stdout er lukket");
      },
    },
  });
  for (const options of [
    { generateId: () => { throw new Error("ingen entropi"); } },
    { tagSentry: () => { throw new Error("sentry nede"); } },
    { logger: brokenLogger },
  ]) {
    const app = express();
    app.use(createRequestLogMiddleware9086({ logger: brokenLogger, ...options }));
    app.get("/ok", (_req, res) => res.json({ ok: true }));
    const res = await withServer(app, (base) => fetch(`${base}/ok`));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  }
});

test("scrubLogLine9086: e-mail, URL-kodet e-mail, Bearer og JWT; JSON forbliver gyldig", () => {
  const line = JSON.stringify({
    message: `user ${EMAIL} sent Bearer ${OPAQUE_TOKEN}`,
    url: `/x?e=${encodeURIComponent(EMAIL)}`,
    dsn: `postgres://user:pw${CANARY_MARK}@db.internal.example.com:5432/x`,
    jwt: JWT,
    keep: "riders 12 og 13, kl. 10:30 @ etape 4",
  });
  const out = scrubLogLine9086(line);
  const parsed = JSON.parse(out);
  assert.equal(parsed.message, "user [email] sent Bearer [redacted]");
  assert.equal(parsed.url, "/x?e=[email]");
  assert.equal(parsed.dsn, "postgres://user:[email]:5432/x");
  assert.equal(parsed.jwt, "[jwt]");
  assert.equal(parsed.keep, "riders 12 og 13, kl. 10:30 @ etape 4");
  assert.ok(!out.toLowerCase().includes(CANARY_MARK));
});

test("scrubLogLine9086 er lineær på lang tekst udefra", () => {
  const hostile = `${"a.".repeat(200_000)}@${"b".repeat(200_000)}`;
  const started = performance.now();
  scrubLogLine9086(hostile);
  assert.ok(performance.now() - started < 1000, "skrubberen må ikke kunne bruges til at låse serveren");
});

test("serverErrorTextForLog gentager aldrig klientens input", () => {
  const syntax = (() => {
    try {
      JSON.parse(PASSWORD);
    } catch (err) {
      return err;
    }
  })();
  assert.ok(syntax.message.includes("hunter2"), "forudsætning: Node citerer input i JSON-fejl");
  assert.equal(serverErrorTextForLog(syntax), undefined);
  assert.equal(serverErrorTextForLog(new URIError(`URI malformed ${CANARY_MARK}`)), undefined);
  assert.equal(
    serverErrorTextForLog(new Error(`duplicate key "${CANARY_MARK}" and '${CANARY_MARK}'\nDETAIL: ${CANARY_MARK}`)),
    'duplicate key "…" and "…"',
  );
  assert.equal(serverErrorTextForLog(new Error("x".repeat(1000))).length, 300);
});

test("resolveLogLevel9086: ukendt eller tom LOG_LEVEL bliver info", () => {
  assert.equal(resolveLogLevel9086(undefined), "info");
  assert.equal(resolveLogLevel9086("  WARN "), "warn");
  assert.equal(resolveLogLevel9086("verbose"), "info");
});

// Sidst i filen: Sentry.init er global for processen (node:test kører hver fil i
// sin egen proces, så andre filer berøres ikke).
test("Sentry: hver fejl får sit eget kalds request_id, og intet uden for et kald", async () => {
  const events = [];
  Sentry.init({
    dsn: "https://public@sentry.invalid/1",
    tracesSampleRate: 0,
    defaultIntegrations: false,
    integrations: [Sentry.httpIntegration()],
    transport: () => ({
      send: async (envelope) => {
        for (const [header, payload] of envelope[1]) if (header.type === "event") events.push(payload);
        return {};
      },
      flush: async () => true,
    }),
  });
  try {
    const app = express();
    app.use(createRequestLogMiddleware9086({ logger: createLogger9086({ stream: { write() {} } }) }));
    app.get("/boom/:n", async (req, res) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      Sentry.captureException(new Error(`boom ${req.params.n}`));
      res.status(500).end();
    });
    const ids = await withServer(app, async (base) => {
      const results = await Promise.all([1, 2, 3].map((n) => fetch(`${base}/boom/${n}`)));
      await Promise.all(results.map((res) => res.arrayBuffer()));
      return results.map((res) => res.headers.get(REQUEST_ID_HEADER));
    });
    Sentry.captureException(new Error("outside"));
    await Sentry.flush(2000);

    const byMessage = new Map(events.map((event) => [event.exception.values[0].value, event.tags || {}]));
    for (const [index, id] of ids.entries()) {
      assert.equal(byMessage.get(`boom ${index + 1}`)?.[SENTRY_REQUEST_ID_TAG], id);
    }
    assert.equal(byMessage.get("outside")?.[SENTRY_REQUEST_ID_TAG], undefined);
  } finally {
    await Sentry.close(1000);
  }
});
