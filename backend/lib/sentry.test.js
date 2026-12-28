import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  monitorCron,
  captureCheckIn,
  toSentryError,
  postgrestExtraFields,
  captureException,
  normalizeMessageForGrouping,
  getEventGroupKey,
  createVolumeLimiter,
  normalizeEventMessages,
  applySupabaseUnavailableFingerprint,
  applySupabaseFailureTags,
  setCronHeartbeatRecorder,
  SENTRY_V10_COMPAT_OPTIONS,
  setupSentryExpressErrorHandler,
} from "./sentry.js";

// I test-env er Sentry disabled (ingen SENTRY_DSN) → monitorCron skal være en ren
// passthrough: kør fn, returnér dens resultat, re-throw dens fejl, uden overhead.

test("monitorCron (Sentry disabled) — kører fn og returnerer resultat", async () => {
  let ran = false;
  const wrapped = monitorCron("test-monitor", async () => {
    ran = true;
    return 42;
  }, { schedule: { type: "interval", value: 5, unit: "minute" } });
  const result = await wrapped();
  assert.equal(ran, true);
  assert.equal(result, 42);
});

test("monitorCron (Sentry disabled) — videresender argumenter", async () => {
  const wrapped = monitorCron("test-monitor", async (a, b) => a + b);
  assert.equal(await wrapped(2, 3), 5);
});

test("monitorCron (Sentry disabled) — re-thrower fn's fejl", async () => {
  const wrapped = monitorCron("test-monitor", async () => {
    throw new Error("boom");
  });
  await assert.rejects(() => wrapped(), /boom/);
});

test("captureCheckIn (Sentry disabled) — no-op, returnerer undefined", () => {
  assert.equal(captureCheckIn({ monitorSlug: "x", status: "ok" }), undefined);
});

// ── #2892: heartbeat-recorder-DI (egen cron_checkins-tabel, uafhængig af Sentry) ──

test("monitorCron — kalder den injicerede heartbeat-recorder efter et vellykket tick", async () => {
  const calls = [];
  setCronHeartbeatRecorder(async (slug, config) => calls.push({ slug, config }));
  try {
    const config = { schedule: { type: "interval", value: 5, unit: "minute" } };
    const wrapped = monitorCron("test-monitor", async () => "ok", config);
    await wrapped();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].slug, "test-monitor");
    assert.equal(calls[0].config, config);
  } finally {
    setCronHeartbeatRecorder(null);
  }
});

test("monitorCron — kalder IKKE heartbeat-recorderen når fn fejler", async () => {
  const calls = [];
  setCronHeartbeatRecorder(async (slug) => calls.push(slug));
  try {
    const wrapped = monitorCron("test-monitor", async () => {
      throw new Error("boom");
    });
    await assert.rejects(() => wrapped(), /boom/);
    assert.equal(calls.length, 0);
  } finally {
    setCronHeartbeatRecorder(null);
  }
});

test("monitorCron — uden en registreret recorder er adfærden uændret (backward-compatible)", async () => {
  setCronHeartbeatRecorder(null);
  const wrapped = monitorCron("test-monitor", async () => 7);
  assert.equal(await wrapped(), 7);
});

// ── toSentryError (#2389 A3): normalisér non-Errors før capture ─────────────────

test("toSentryError — ægte Error passerer uændret igennem", () => {
  const original = new Error("boom");
  assert.equal(toSentryError(original), original);
});

test("toSentryError — Supabase plain-object bliver Error med besked + code, uden stack", () => {
  const err = toSentryError({ message: "duplicate key value", code: "23505", details: "Key (id)=..." });
  assert.ok(err instanceof Error);
  assert.equal(err.message, "duplicate key value");
  assert.equal(err.code, "23505");
  assert.equal(err.details, "Key (id)=...");
  assert.equal(err.stack, "", "stack strippes så Sentry grupperer på besked, ikke wrap-site");
});

test("toSentryError — string og objekt uden message får brugbar titel", () => {
  assert.equal(toSentryError("noget gik galt").message, "noget gik galt");
  assert.equal(toSentryError({ status: 500 }).message, '{"status":500}');
  assert.equal(toSentryError(null).message, "Unknown error (non-Error captured)");
});

test("toSentryError — Cloudflare HTML-fejlside normaliseres til én læsbar linje", () => {
  const html = "<!DOCTYPE html><html><title>supabase.co | 522: Connection timed out</title></html>";
  assert.equal(toSentryError({ message: html }).message, "Supabase unavailable (522 Connection timed out)");
});

// ── #5224: PostgREST-fejl uden message ({message:""} i Sentry, CYCLINGZONE-5X) ──

test("toSentryError — #5224 acceptkriterie: { code, message: '' } giver koden en synlig plads i beskeden", () => {
  const err = toSentryError({ code: "57014", message: "" });
  assert.ok(err instanceof Error);
  assert.notEqual(err.message, "", "en tom besked er netop den bug der skal fikses");
  assert.match(err.message, /57014/);
  assert.equal(err.code, "57014");
});

test("toSentryError — code uden message serialiseres som en læsbar linje, ikke rå JSON", () => {
  const err = toSentryError({ code: "42501", details: "Key (id)=(1)", hint: "Grant SELECT", message: "" });
  // CodeRabbit (denne PR): kun `code` i beskeden — `details`/`hint` kan bære
  // rækkeværdier (PII) og må ALDRIG ende i en Sentry-issue-titel.
  assert.equal(err.message, "code=42501");
  assert.equal(err.code, "42501");
  assert.doesNotMatch(err.message, /Key \(id\)/, "details må ikke lække ind i beskeden");
  assert.doesNotMatch(err.message, /Grant SELECT/, "hint må ikke lække ind i beskeden");
});

test("toSentryError — en Error-INSTANS med tom besked (PostgrestError via .throwOnError()) fikses også", () => {
  // @supabase/postgrest-js' PostgrestError arver fra Error - den tidligere
  // "instanceof Error"-shortcut lod den passere UÆNDRET selv med message: "".
  const original = Object.assign(new Error(""), { code: "57014", name: "PostgrestError" });
  const err = toSentryError(original);
  assert.equal(err, original, "samme instans genbruges, ikke en syntetisk kopi");
  assert.notEqual(err.message, "");
  assert.match(err.message, /57014/);
});

test("toSentryError — en ægte Error med en RIGTIG besked ændres ikke, heller ikke når den også har code/details", () => {
  // Skal IKKE overskrive en brugbar besked bare fordi code/details findes.
  const original = Object.assign(new Error("permission denied for table \"riders\""), { code: "42501" });
  assert.equal(toSentryError(original), original);
  assert.equal(original.message, "permission denied for table \"riders\"");
});

test("toSentryError — objekt HELT uden message/code/details/hint falder tilbage til JSON.stringify (uændret fra før)", () => {
  // Fastholder den eksisterende adfærd for #2389's egen test ({status:500}).
  assert.equal(toSentryError({ status: 500 }).message, '{"status":500}');
});

test("postgrestExtraFields — løfter KUN code op som Sentry-extra (CodeRabbit: details/hint kan bære PII)", () => {
  const extra = postgrestExtraFields({ code: "57014", details: "Key (email)=(bruger@eksempel.dk)", hint: "h", message: "" });
  assert.deepEqual(extra, { pg_code: "57014" });
});

test("postgrestExtraFields — kun de felter der faktisk findes, ingen undefined-støj", () => {
  assert.deepEqual(postgrestExtraFields({ code: "57014" }), { pg_code: "57014" });
  assert.deepEqual(postgrestExtraFields(new Error("boom")), {});
  assert.deepEqual(postgrestExtraFields(null), {});
  assert.deepEqual(postgrestExtraFields("noget gik galt"), {});
});

// ── #5015: captureException understøtter et eksplicit `level` ───────────────
// (nedgraderer en boot-netværksfejl der overlevede sine retries til "warning"
// i stedet for Sentrys default "error"). Sentry er disabled i test-env, så
// selve Sentry.captureException-kaldet kan ikke observeres her direkte — men
// funktionen skal i det mindste acceptere `level` uden at kaste, og IKKE lade
// den lække ind i `extra` som en overset nøgle (den var tidligere en del af
// `...extra`-resten før #5015 gav den sin egen destructuring).
test("captureException — accepterer et level-felt i context uden at kaste (Sentry disabled i test)", () => {
  assert.doesNotThrow(() => captureException(new Error("boom"), { level: "warning", fingerprint: ["x"] }));
});

// ── #2900: volumen-guard — normalizeMessageForGrouping ──────────────────────
// Reproducerer CYCLINGZONE-31-mønstret: en per-hold-loop capturer "hold <id>
// fejlede: <besked>" for N forskellige hold uden fast fingerprint. Uden
// normalisering ville hver besked være en unik gruppe og guarden ville aldrig
// slå til.

test("normalizeMessageForGrouping — tal erstattes så per-id-beskeder grupperes ens", () => {
  const a = normalizeMessageForGrouping("hold 123 fejlede: timeout");
  const b = normalizeMessageForGrouping("hold 987654 fejlede: timeout");
  assert.equal(a, b);
  assert.equal(a, "hold <n> fejlede: timeout");
});

test("normalizeMessageForGrouping — UUID'er erstattes så per-id-beskeder grupperes ens", () => {
  const a = normalizeMessageForGrouping("team 3fa85f64-5717-4562-b3fc-2c963f66afa6 blocked");
  const b = normalizeMessageForGrouping("team 11111111-2222-3333-4444-555555555555 blocked");
  assert.equal(a, b);
  assert.equal(a, "team <uuid> blocked");
});

test("normalizeMessageForGrouping — håndterer null/undefined uden at kaste", () => {
  assert.equal(normalizeMessageForGrouping(null), "");
  assert.equal(normalizeMessageForGrouping(undefined), "");
});

// ── getEventGroupKey ─────────────────────────────────────────────────────────

test("getEventGroupKey — bruger fast fingerprint når call-site har sat en", () => {
  const event = { fingerprint: ["ai-trim-persistent-stall"], exception: { values: [{ type: "Error", value: "hold 1 fastlåst" }] } };
  assert.equal(getEventGroupKey(event), "fp:ai-trim-persistent-stall");
});

test("getEventGroupKey — falder tilbage til type+normaliseret besked uden fingerprint", () => {
  const eventA = { exception: { values: [{ type: "Error", value: "hold 123 fejlede: timeout" }] } };
  const eventB = { exception: { values: [{ type: "Error", value: "hold 456 fejlede: timeout" }] } };
  assert.equal(getEventGroupKey(eventA), getEventGroupKey(eventB));
});

test("getEventGroupKey — forskellige exception-typer grupperes forskelligt", () => {
  const eventA = { exception: { values: [{ type: "TypeError", value: "x" }] } };
  const eventB = { exception: { values: [{ type: "RangeError", value: "x" }] } };
  assert.notEqual(getEventGroupKey(eventA), getEventGroupKey(eventB));
});

// ── createVolumeLimiter ──────────────────────────────────────────────────────
// Kernekontrakten (#2900): (1) FØRSTE forekomst af enhver gruppe slipper altid
// igennem — vi må aldrig tabe den første forekomst af en ny fejl (kontrakt-
// krav). (2) Gentagelser ud over loftet i SAMME vindue droppes. (3) Nyt vindue
// nulstiller tælleren, så guarden er en rate-limit, ikke en permanent mute.

test("createVolumeLimiter — første event i en gruppe slipper altid igennem", () => {
  const limiter = createVolumeLimiter({ maxPerWindow: 3, windowMs: 1000 });
  const result = limiter.check("group-a", 0);
  assert.equal(result.allow, true);
});

test("createVolumeLimiter — tillader op til maxPerWindow, dropper derefter i samme vindue", () => {
  const limiter = createVolumeLimiter({ maxPerWindow: 3, windowMs: 1000 });
  const results = [1, 2, 3, 4, 5].map((i) => limiter.check("group-a", i));
  assert.deepEqual(results.map((r) => r.allow), [true, true, true, false, false]);
  assert.equal(results[3].suppressedInWindow, 1);
  assert.equal(results[4].suppressedInWindow, 2);
});

test("createVolumeLimiter — en anden gruppe rammes ikke af en gruppes loft (CYCLINGZONE-31-scenariet: mange forskellige hold)", () => {
  const limiter = createVolumeLimiter({ maxPerWindow: 2, windowMs: 1000 });
  // Simulér 10 forskellige hold der hver kun fejler ÉN gang — ingen af dem
  // bør nogensinde droppes, uanset hvor mange DISTINKTE grupper der findes.
  for (let teamId = 0; teamId < 10; teamId += 1) {
    const result = limiter.check(`team-${teamId}`, 0);
    assert.equal(result.allow, true, `hold ${teamId} skulle IKKE droppes (kun 1. forekomst)`);
  }
});

test("createVolumeLimiter — nyt vindue nulstiller tælleren (rate-limit, ikke permanent mute)", () => {
  const limiter = createVolumeLimiter({ maxPerWindow: 2, windowMs: 1000 });
  limiter.check("group-a", 0);
  limiter.check("group-a", 100);
  const dropped = limiter.check("group-a", 200);
  assert.equal(dropped.allow, false, "3. event i samme vindue skal droppes");
  const afterWindow = limiter.check("group-a", 1500);
  assert.equal(afterWindow.allow, true, "event i NYT vindue skal slippe igennem igen");
});

test("createVolumeLimiter — maxTrackedKeys begrænser hukommelsesforbrug (FIFO-eviction af ældste gruppe)", () => {
  const limiter = createVolumeLimiter({ maxPerWindow: 5, windowMs: 1000, maxTrackedKeys: 2 });
  limiter.check("a", 0);
  limiter.check("b", 0);
  assert.equal(limiter.size(), 2);
  limiter.check("c", 0); // skal evicte "a" (ældste)
  assert.equal(limiter.size(), 2);
});

// ── normalizeEventMessages (#3052 / CYCLINGZONE-3X) ──────────────────────────

// Cloudflares fejlside som den lander i error.message. Forkortet, men med de
// markører normaliseringen leder efter (title + Ray ID).
const CF_522_PAGE = `<!DOCTYPE html>
<html class="no-js" lang="en-US"><head>
<title>supabase.co | 522: Connection timed out</title>
</head><body><div id="cf-error-details">
Cloudflare Ray ID: a214d8d2cc4034b7
</div></body></html>`;

test("normalizeEventMessages — koger HTML-fejlside i exception-value ned, bevarer call-site-præfiks", () => {
  const event = {
    exception: { values: [{ type: "Error", value: `stall-watchdog seasons: ${CF_522_PAGE}` }] },
  };
  normalizeEventMessages(event);
  assert.equal(
    event.exception.values[0].value,
    "stall-watchdog seasons: Supabase unavailable (522 Connection timed out)"
  );
});

test("normalizeEventMessages — normaliserer også event.message (captureMessage-stien)", () => {
  const event = { message: CF_522_PAGE };
  normalizeEventMessages(event);
  assert.equal(event.message, "Supabase unavailable (522 Connection timed out)");
});

test("normalizeEventMessages — almindelige fejl passerer uændret igennem", () => {
  const event = {
    message: "noget gik galt",
    exception: { values: [{ type: "Error", value: 'permission denied for table "riders"' }] },
  };
  normalizeEventMessages(event);
  assert.equal(event.message, "noget gik galt");
  assert.equal(event.exception.values[0].value, 'permission denied for table "riders"');
});

test("normalizeEventMessages — tåler events uden message/exception", () => {
  assert.doesNotThrow(() => normalizeEventMessages({}));
  assert.doesNotThrow(() => normalizeEventMessages(null));
  assert.doesNotThrow(() => normalizeEventMessages({ exception: { values: [{}] } }));
});

// Den egentlige gevinst: to udfald af SAMME outage bærer forskellige Ray ID'er og
// tidsstempler i den rå HTML, så de ville få hver sin grupperingsnøgle. Efter
// normalisering (som beforeSend kører FØR getEventGroupKey) grupperer de sammen.
test("normalizeEventMessages — to udfald af samme outage får samme grupperingsnøgle", () => {
  const build = (rayId) => ({
    exception: {
      values: [{
        type: "Error",
        value: `stall-watchdog seasons: ${CF_522_PAGE.replace("a214d8d2cc4034b7", rayId)}`,
      }],
    },
  });
  const a = normalizeEventMessages(build("aaaaaaaaaaaaaaaa"));
  const b = normalizeEventMessages(build("bbbbbbbbbbbbbbbb"));
  assert.equal(getEventGroupKey(a), getEventGroupKey(b));
});

// #6607: Sentry 11's dataCollection-default er mere tilladende end v10 (IP,
// cookies, bodies). Baseline'en skal eksplicit holde v10's restriktive adfærd.
test("SENTRY_V10_COMPAT_OPTIONS — bevarer v10's restriktive data-indsamling (#6607)", () => {
  const { attachStacktrace, dataCollection } = SENTRY_V10_COMPAT_OPTIONS;
  assert.equal(attachStacktrace, false);
  assert.equal(SENTRY_V10_COMPAT_OPTIONS.traceLifecycle, "static");
  assert.equal(dataCollection.userInfo, false);
  assert.equal(dataCollection.cookies, false);
  assert.deepEqual(dataCollection.httpBodies, []);
  assert.equal(dataCollection.databaseQueryData, false);
  assert.equal(dataCollection.queues, false);
  assert.deepEqual(dataCollection.genAI, { inputs: false, outputs: false });
  for (const direction of ["request", "response"]) {
    assert.ok(dataCollection.httpHeaders[direction].deny.includes("forwarded"));
    assert.ok(dataCollection.httpHeaders[direction].deny.includes("-ip"));
  }
});

test("setupSentryExpressErrorHandler (Sentry disabled) — monterer ingen middleware", () => {
  let used = 0;
  setupSentryExpressErrorHandler({ use: () => { used++; } }, { shouldHandleError: () => true });
  assert.equal(used, 0);
});

// Documentation-derived fixtures, not captured Sentry events (read access unavailable).
// https://developers.cloudflare.com/fundamentals/reference/error-responses/
function cloudflareProblem(status = 521, overrides = {}) {
  return {
    type: `https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-${status}/`,
    title: `Error ${status}: provider summary`,
    status,
    detail: "Provider explanation",
    instance: "aaaaaaaaaaaaaaaa",
    error_code: status,
    ray_id: "aaaaaaaaaaaaaaaa",
    timestamp: "2026-10-02T19:26:25Z",
    cloudflare_error: true,
    ...overrides,
  };
}


test("Sentry-only problem-JSON has stable titles with untouched Error diagnostics and frames", () => {
  for (const [status, label] of [[521, "Web server is down"], [522, "Connection timed out"], [525, "SSL handshake failed"]]) {
    const events = [];
    for (const id of ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"]) {
      const raw = JSON.stringify(cloudflareProblem(status, { instance: id, ray_id: id, timestamp: id === "aaaaaaaaaaaaaaaa" ? "2026-10-02T19:26:25Z" : "2026-10-02T19:27:25Z" }));
      const error = Object.assign(new Error(raw, { cause: new Error(raw) }), { code: 0, details: "private details", hint: "private hint" });
      const descriptors = Object.getOwnPropertyDescriptors(error);
      assert.equal(toSentryError(error), error);
      const frames = [{ filename: "original.js", function: "caller", lineno: 17 }];
      const event = { message: raw, exception: { values: [
        { type: "Error", value: raw, stacktrace: { frames } },
        { type: "Error", value: 'updateStandings: ' + raw, stacktrace: { frames } },
      ] } };
      assert.equal(normalizeEventMessages(event), event);
      const expected = 'Supabase unavailable (' + status + ' ' + label + ')';
      assert.equal(event.message, expected);
      assert.equal(event.exception.values[0].value, expected);
      assert.equal(event.exception.values[1].value, 'updateStandings: ' + expected);
      assert.equal(event.exception.values[0].stacktrace.frames, frames);
      assert.deepEqual(Object.getOwnPropertyDescriptors(error), descriptors);
      assert.equal(error.cause.message, raw);
      assert.doesNotMatch(JSON.stringify(event), /private|ray_id|timestamp|instance|provider summary/);
      events.push(event);
    }
    assert.equal(getEventGroupKey(events[0]), getEventGroupKey(events[1]));
  }
});

test("Sentry-only problem-JSON rejects malformed, unsupported and ordinary application JSON", () => {
  const valid = cloudflareProblem();
  for (const raw of [
    '{}', 'null', '[]', '{"status":521', JSON.stringify([valid]),
    JSON.stringify({ message: "Application failure", status: 521 }),
    JSON.stringify({ ...valid, type: "https://example.com/error-521/" }),
    JSON.stringify({ ...valid, type: valid.type + '?token=private' }),
    JSON.stringify({ ...valid, status: "521" }),
    JSON.stringify({ ...valid, error_code: 522 }),
    JSON.stringify({ ...valid, cloudflare_error: false }),
    JSON.stringify(cloudflareProblem(523)),
    JSON.stringify({ ...valid, title: null }),
    JSON.stringify({ ...valid, detail: null }),
    JSON.stringify({ ...valid, instance: null }),
    'https://private.example/token: ' + JSON.stringify(valid),
  ]) {
    const event = { message: raw, exception: { values: [{ value: raw }] } };
    normalizeEventMessages(event);
    assert.equal(event.message, raw);
    assert.equal(event.exception.values[0].value, raw);
  }
});

test("Sentry-only JSON handles existing colon-separated call-site labels", () => {
  for (const prefix of [
    "resolveAuctionConfig: could not read auction_timing_config: ",
    "contractBatchExtension: could not load active season: ",
  ]) {
    const events = [];
    for (const ray_id of ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"]) {
      const raw = prefix + JSON.stringify(cloudflareProblem(521, { ray_id, instance: ray_id }));
      const frames = [{ filename: "original.js", function: "caller", lineno: 17 }];
      const stacktrace = { frames };
      const event = { message: raw, exception: { values: [{ type: "Error", value: raw, stacktrace }] } };
      normalizeEventMessages(event);
      const expected = prefix + "Supabase unavailable (521 Web server is down)";
      assert.equal(event.message, expected);
      assert.equal(event.exception.values[0].value, expected);
      assert.equal(event.exception.values[0].stacktrace, stacktrace);
      assert.equal(event.exception.values[0].stacktrace.frames, frames);
      events.push(event);
    }
    assert.equal(getEventGroupKey(events[0]), getEventGroupKey(events[1]));
  }
  for (const prefix of [
    "https://private.example/token: ",
    "resolveAuctionConfig: token=private: ",
    "resolveAuctionConfig:\ncould not read config: ",
    "resolveAuctionConfig:\tcould not read config: ",
    "a".repeat(81) + ": ",
    "resolveAuctionConfig:: ",
  ]) {
    const raw = prefix + JSON.stringify(cloudflareProblem());
    const event = { message: raw, exception: { values: [{ value: raw }] } };
    normalizeEventMessages(event);
    assert.equal(event.message, raw);
    assert.equal(event.exception.values[0].value, raw);
  }
});

// ── #7917: ét nedbrud giver én alarm ─────────────────────────────────────────

const OUTAGE_NOW = new Date("2026-11-08T12:00:00.000Z");
const outageEvent = (value, extra = {}) => ({ exception: { values: [{ type: "Error", value }] }, ...extra });

test("fingerprint — begge nedbrudsbeskeder samles i ét issue på tværs af call-sites", () => {
  const events = [
    outageEvent("stall-watchdog seasons: Supabase unavailable (522 Connection timed out)"),
    outageEvent("updateStandings: Supabase unavailable (503)"),
    outageEvent("Could not query the database for the schema cache. Retrying."),
    { message: "load: Supabase unavailable (HTML error page)" },
  ].map((event) => applySupabaseUnavailableFingerprint(event, OUTAGE_NOW));

  for (const event of events) {
    assert.deepEqual(event.fingerprint, ["supabase-unavailable", "2026-11-08"]);
  }
  assert.equal(new Set(events.map(getEventGroupKey)).size, 1, "volumen-guarden ser også én gruppe");
});

test("fingerprint — HTML-fejlsiden klassificeres efter normaliseringen", () => {
  const html = "poll: <!DOCTYPE html><title>supabase.co | 522: Connection timed out</title>";
  const event = outageEvent(html);
  assert.equal(applySupabaseUnavailableFingerprint(structuredClone(event), OUTAGE_NOW).fingerprint, undefined);
  normalizeEventMessages(event);
  applySupabaseUnavailableFingerprint(event, OUTAGE_NOW);
  assert.deepEqual(event.fingerprint, ["supabase-unavailable", "2026-11-08"]);
});

test("fingerprint — datoen er dansk, så et nyt dansk døgn alarmerer igen", () => {
  // 23:30 UTC er 00:30 næste dag i København om vinteren.
  const seconds = Date.UTC(2026, 10, 8, 23, 30) / 1000;
  const event = applySupabaseUnavailableFingerprint(
    outageEvent("Supabase unavailable (522)", { timestamp: seconds }),
    OUTAGE_NOW,
  );
  assert.deepEqual(event.fingerprint, ["supabase-unavailable", "2026-11-09"]);
});

test("fingerprint — et eksplicit fingerprint vinder", () => {
  const explicit = ["discord-webhook-outbox-duplicate-risk"];
  const event = applySupabaseUnavailableFingerprint(
    outageEvent("delete fejlede: Supabase unavailable (522)", { fingerprint: explicit }),
    OUTAGE_NOW,
  );
  assert.deepEqual(event.fingerprint, explicit);
});

test("fingerprint — andre transiente fejl grupperes ikke", () => {
  for (const value of ["fetch failed", "canceling statement due to statement timeout", "code=57014"]) {
    const event = applySupabaseUnavailableFingerprint(outageEvent(value), OUTAGE_NOW);
    assert.equal(event.fingerprint, undefined, value);
  }
});

test("fingerprint — tåler events uden besked", () => {
  assert.deepEqual(applySupabaseUnavailableFingerprint({}, OUTAGE_NOW), {});
  assert.equal(applySupabaseUnavailableFingerprint(null, OUTAGE_NOW), null);
});

test("beforeSend sætter fingerprint efter normalisering og før grupperingsnøglen", () => {
  const source = readFileSync(new URL("./sentry.js", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("beforeSend(event)"));
  const normalize = body.indexOf("normalizeEventMessages(event);");
  const fingerprint = body.indexOf("applySupabaseUnavailableFingerprint(event);");
  const groupKey = body.indexOf("getEventGroupKey(event);");
  assert.ok(normalize > -1 && normalize < fingerprint && fingerprint < groupKey);
});

// ── CYCLINGZONE-CB: statuskode og antal forsøg på fejlen ─────────────────────
const crumbAt = (timestamp, status, attempts) => ({ category: "supabase.fetch", timestamp, data: { status, attempts } });
const unavailable = (breadcrumbs) => ({
  timestamp: 1000,
  exception: { values: [{ value: "dm: could not load conversations: Supabase unavailable (HTML error page)" }] },
  breadcrumbs,
});

test("applySupabaseFailureTags — den nyeste status og antal forsøg kommer på databasefejlen", () => {
  const event = applySupabaseFailureTags(unavailable([crumbAt(980, 522, 1), crumbAt(999, 502, 3), { category: "http", timestamp: 1000 }]));
  assert.deepEqual(event.tags, { supabase_status: "502", supabase_attempts: "3" });
});

test("applySupabaseFailureTags — også gateway-beskeder uden HTML-side", () => {
  for (const message of ["x: Bad Gateway", "Gateway Timeout", "Timed out acquiring connection from connection pool."]) {
    const event = applySupabaseFailureTags({ timestamp: 1000, message, breadcrumbs: [crumbAt(999, 504, 1)] });
    assert.equal(event.tags?.supabase_status, "504", message);
  }
});

test("applySupabaseFailureTags — fejl fra Discord og betalinger får aldrig databasens tags", () => {
  for (const message of ["postDm 502: Bad Gateway", "Alunta GET /x -> 504: Gateway Timeout"]) {
    assert.equal(applySupabaseFailureTags({ timestamp: 1000, message, breadcrumbs: [crumbAt(999, 504, 1)] }).tags, undefined);
  }
});

test("applySupabaseFailureTags — ingen tags, når det er tvivlsomt, hvilket kald fejlen kom fra", () => {
  assert.equal(applySupabaseFailureTags(unavailable([crumbAt(998, 504, 1), crumbAt(999, 502, 3)])).tags, undefined);
  const other = unavailable([crumbAt(999, 502, 3)]);
  other.exception.values[0].value = "x: Supabase unavailable (522 Connection timed out)";
  assert.equal(applySupabaseFailureTags(other).tags, undefined);
});

test("applySupabaseFailureTags — gamle brødkrummer og andre fejl får ingen tags", () => {
  assert.equal(applySupabaseFailureTags(unavailable([crumbAt(980, 502, 3)])).tags, undefined);
  assert.equal(applySupabaseFailureTags(unavailable(undefined)).tags, undefined);
  const other = { timestamp: 1000, message: "permission denied", breadcrumbs: [crumbAt(999, 502, 3)] };
  assert.equal(applySupabaseFailureTags(other).tags, undefined);
});
