import * as Sentry from "@sentry/node";
import {
  normalizeSupabaseErrorMessage,
  normalizeSentrySupabaseErrorMessage,
  isSupabaseUnavailableMessage,
} from "./supabaseErrorNormalize.js";
import { shouldReportToSentry } from "./errorMiddleware.js";
import { copenhagenDateString } from "./copenhagenTime.js";

let enabled = false;

// #6607 (Sentry 10 → 11): v11 fjernede `sendDefaultPii` og gjorde den nye
// `dataCollection` MERE tilladende som default (bruger-IP, cookies, request-/
// response-bodies, DB-query-data). Vi sendte aldrig `sendDefaultPii`, så v10-
// adfærden var den restriktive. Sentrys migrationsguide siger eksplicit: lad
// IKKE `dataCollection` stå tom hvis v10-adfærden skal bevares — her er
// baseline'en ordret fra guiden, plus v10's 7 context-linjer (v11: 5).
// `attachStacktrace: false` bevarer v10-grupperingen: v11 sætter som default en
// syntetisk stack på captureMessage og ikke-Error-værdier, hvilket splitter
// eksisterende issue-grupper og tæller beskeder som "errored" sessions.
// `traceLifecycle: "static"` holder v10's transaktions-model (v11-default er
// span streaming), anbefalet i #6121 som start.
const PII_DENY = ["forwarded", "-ip", "remote-", "via", "-user"];
export const SENTRY_V10_COMPAT_OPTIONS = Object.freeze({
  attachStacktrace: false,
  traceLifecycle: "static",
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: { deny: PII_DENY }, response: { deny: PII_DENY } },
    httpBodies: [],
    urlQueryParams: { deny: PII_DENY },
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    graphQL: { document: false, variables: false },
    frameContextLines: 7,
  },
});

// #2389 (A3): Supabase-js' query-fejl er PLAIN OBJECTS ({message, code, details,
// hint}), ikke Error-instanser. Sendes de rå til Sentry.captureException, bliver
// issue-titlen "captureException"/"<unknown>" og ALT grupperer i én bunke. Der er
// 30+ `throw someError;`-steder i lib/ der ender her via trackedTick m.fl., så
// normalisér centralt: syntetisér et Error med beskrivende besked, bevar code/
// details, og STRIP stacken — den syntetiske stack ville pege på denne fil for
// alle fejl og få Sentry til at gruppere ALT som ét issue; uden stack grupperer
// Sentry på type+besked, hvilket er præcis den ønskede adfærd for DB-fejl.

// #5224: en tom `message` er ikke en grund til at give op — PostgREST sætter
// ofte `code` selvom `message` er tom (fx et HEAD-svar hvor body er strippet af
// protokollen, eller et postgres-svar uden tekst). En kort `code=…`-linje er
// langt mere brugbar i en Sentry-issue-titel end det uforudsigelige
// `JSON.stringify(error)`-fallback nedenfor.
//
// CodeRabbit (denne PR): `details`/`hint` er BEVIDST udeladt her — PostgREST
// lægger ofte de faktiske rækkeværdier i `details` (fx en unique-constraint-
// fejl: "Key (email)=(bruger@eksempel.dk) already exists"), og `hint` kan
// citere samme data. `code` er et stabilt, dataløst enum-lignende felt
// (Postgres SQLSTATE / PostgREST-kode) og er det eneste af de tre der er
// sikkert at sende til Sentry uden risiko for at lække PII.
function postgrestFieldsSummary(error) {
  if (!error || typeof error !== "object") return "";
  return error.code ? `code=${error.code}` : "";
}

export function toSentryError(error) {
  // #5224: @supabase/postgrest-js' `PostgrestError`-KLASSE arver fra Error (den
  // bruges når et kald har `.throwOnError()`), så "instanceof Error" alene ikke
  // er nok til at afgøre om fejlen bærer en brugbar besked — en PostgrestError
  // kan sagtens have `message: ""` mens code/details/hint ER sat. Den tidligere
  // `if (error instanceof Error) return error;` lod den slags event'er passere
  // med en tom besked ({message:""} i Sentry, CYCLINGZONE-5X) uden at kigge på
  // de PostgREST-felter der rent faktisk var der.
  const hasOwnMessage = error instanceof Error && typeof error.message === "string" && error.message.length > 0;
  if (hasOwnMessage) return error;

  const rawMessage = error == null
    ? ""
    : (typeof error.message === "string" && error.message) ||
      (typeof error === "string" ? error : "") ||
      postgrestFieldsSummary(error) ||
      (() => { try { return JSON.stringify(error); } catch { return String(error); } })();
  const message = normalizeSupabaseErrorMessage(rawMessage) || "Unknown error (non-Error captured)";

  // Er `error` allerede en Error-instans (bare med en tom besked), genbruges DEN
  // — vi mister ellers dens ægte stack/name/øvrige felter for ingenting.
  const err = error instanceof Error ? error : new Error(message);
  if (error instanceof Error) err.message = message;
  if (error && typeof error === "object") {
    if (error.code != null) err.code = error.code;
    if (error.details != null) err.details = error.details;
    if (error.hint != null) err.hint = error.hint;
  }
  if (!(error instanceof Error)) err.stack = ""; // gruppér på besked, ikke på den syntetiske wrap-stack
  return err;
}

function releaseName() {
  return process.env.SENTRY_RELEASE ||
    process.env.RAILWAY_GIT_COMMIT_SHA ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    undefined;
}

function sampleRateFromEnv() {
  const value = Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0);
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function positiveIntFromEnv(raw, fallback) {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

// #2900 — SDK-level volumen-guard (defense-in-depth BAG app-lags fingerprinting).
// CYCLINGZONE-31 brændte 11.992 events på ét døgn (97,9 % af 90-dages-kvoten,
// verificeret via Sentry search_events 25/7) fordi runAiTeamTrimHealSweepCron
// capturede ÉN Error PR HOLD PR TICK uden fast fingerprint (65 hold × 5-min-
// kadence). #2434/#2435 fixede DEN specifikke sweep (aggregeret capture, fast
// fingerprint — se cron.js linje ~668/698). Denne guard er backstoppen for
// NÆSTE tilsvarende bug et vilkårligt andet sted i koden: uanset om en
// udvikler glemmer en fingerprint, kan ÉN fejl-gruppe aldrig sende mere end
// VOLUME_LIMIT_MAX_PER_WINDOW events pr. VOLUME_LIMIT_WINDOW_MS til Sentry.
//
// Bevidst IKKE et globalt sampleRate (som ville droppe et tilfældigt udsnit,
// inkl. potentielt den FØRSTE forekomst af en helt ny fejl) — i stedet et
// per-gruppe token-vindue: tælleren for en gruppe starter ved 0 for hvert nyt
// vindue, så den FØRSTE event i en ny fejl-gruppe altid slipper igennem
// (0 < max er altid sandt). Kun GENTAGELSER ud over loftet inden for samme
// vindue droppes — nye fejltyper og nye issues opdages stadig med det samme,
// og alert-regel 559456 ("notification for high priority issues") fyrer
// stadig på issue-oprettelse, ikke på event-volumen.
const VOLUME_LIMIT_WINDOW_MS = positiveIntFromEnv(process.env.SENTRY_VOLUME_LIMIT_WINDOW_MS, 10 * 60 * 1000);
const VOLUME_LIMIT_MAX_PER_WINDOW = positiveIntFromEnv(process.env.SENTRY_VOLUME_LIMIT_MAX_PER_WINDOW, 20);
const VOLUME_LIMIT_MAX_TRACKED_KEYS = positiveIntFromEnv(process.env.SENTRY_VOLUME_LIMIT_MAX_TRACKED_KEYS, 500);

// UUID + tal erstattes med pladsholdere, så en loop der capturer "hold <id>
// fejlede: <besked>" for 65 forskellige hold grupperes som ÉN nøgle her, selv
// uden en eksplicit Sentry-fingerprint på call-site'et (netop CYCLINGZONE-31-
// mønstret). Eksporteret for test.
export function normalizeMessageForGrouping(message) {
  return String(message ?? "")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\d+/g, "<n>")
    .slice(0, 160);
}

// Grupperingsnøgle for volumen-guarden. Bruger en eksplicit fingerprint hvis
// call-site'et har sat en (fx de aggregerede #2407/#2434-captures i cron.js —
// de ligger allerede langt under loftet, så guarden er no-op for dem). Ellers
// falder den tilbage til exception-type + normaliseret besked. Eksporteret
// for test.
export function getEventGroupKey(event) {
  if (Array.isArray(event?.fingerprint) && event.fingerprint.length) {
    return `fp:${event.fingerprint.join("|")}`;
  }
  const exception = event?.exception?.values?.[0];
  const type = exception?.type || "Error";
  const message = exception?.value || event?.message || "";
  return `msg:${type}:${normalizeMessageForGrouping(message)}`;
}

// Ren, testbar factory (ingen modul-scoped state) — et lille per-nøgle
// tælle-vindue. Map'en ryddes ikke aktivt for udløbne nøgler mellem kald, men
// er hård-begrænset til maxTrackedKeys distinkte grupper (FIFO-eviction) så
// en lang-levende proces ikke vokser ubegrænset selv med mange fejltyper.
export function createVolumeLimiter({
  maxPerWindow = VOLUME_LIMIT_MAX_PER_WINDOW,
  windowMs = VOLUME_LIMIT_WINDOW_MS,
  maxTrackedKeys = VOLUME_LIMIT_MAX_TRACKED_KEYS,
} = {}) {
  const buckets = new Map(); // key -> { windowStart, count, suppressed }

  return {
    // Returnerer { allow, suppressedInWindow }. allow=false ⇒ drop eventet.
    // suppressedInWindow tælles op pr. drop og nulstilles ved nyt vindue —
    // bruges af kalderen til at logge "har nået loftet" kun ÉN gang pr. vindue.
    check(key, now = Date.now()) {
      let bucket = buckets.get(key);
      if (!bucket || now - bucket.windowStart >= windowMs) {
        if (!bucket && buckets.size >= maxTrackedKeys) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey !== undefined) buckets.delete(oldestKey);
        }
        bucket = { windowStart: now, count: 0, suppressed: 0 };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      if (bucket.count > maxPerWindow) {
        bucket.suppressed += 1;
        return { allow: false, suppressedInWindow: bucket.suppressed };
      }
      return { allow: true, suppressedInWindow: 0 };
    },
    size() {
      return buckets.size;
    },
  };
}

const defaultVolumeLimiter = createVolumeLimiter();

// #3052 — SDK-level besked-normalisering (defense-in-depth BAG toSentryError).
//
// toSentryError normaliserer kun værdier der IKKE allerede er Error-instanser
// (linje 15: `if (error instanceof Error) return error;`). Men det dominerende
// mønster i backenden er `throw new Error(\`min-kontekst: ${err.message}\`)` —
// 112 filer gør det, mod 8 der bruger withSupabaseRetry/toSupabaseError. Når
// Supabase-gatewayen svarer med en Cloudflare-fejlside, ryger hele HTML-siden
// derfor med som issue-titel (CYCLINGZONE-3X: "Error: stall-watchdog seasons:
// <!DOCTYPE html>…"), og fordi siden bærer et unikt Ray ID grupperer to udfald
// af SAMME outage ikke engang sammen.
//
// Her er det ét sted der dækker alle call-sites, uden en 112-filers refaktor.
// Kører FØR getEventGroupKey, så både Sentrys gruppering og volumen-guarden
// ser den korte besked. Muterer kun Sentry-eventet — aldrig applikationens
// egne fejl-objekter.
export function normalizeEventMessages(event) {
  if (!event || typeof event !== "object") return event;
  if (typeof event.message === "string") {
    event.message = normalizeSentrySupabaseErrorMessage(event.message);
  }
  for (const value of event.exception?.values || []) {
    if (typeof value?.value === "string") {
      value.value = normalizeSentrySupabaseErrorMessage(value.value);
    }
  }
  return event;
}

// #7917: ét databasenedbrud blev til mange Sentry-issues, fordi hvert call-site
// har sit eget præfiks foran "Supabase unavailable (...)". Alle events i klassen
// samles her i ét issue pr. dansk døgn: datoen gør, at et nyt nedbrudsdøgn åbner
// et nyt issue og dermed alarmerer igen, i stedet for at lande i gårsdagens.
//
// Et eksplicit fingerprint fra call-site'et vinder altid. Det bruges af de
// signaler, der ikke må forsvinde i klassen (fx risiko for dobbelt-levering).
export function applySupabaseUnavailableFingerprint(event, now = new Date()) {
  if (!event || typeof event !== "object") return event;
  if (Array.isArray(event.fingerprint) && event.fingerprint.length) return event;

  const messages = [event.message, ...(event.exception?.values || []).map((value) => value?.value)];
  if (!messages.some(isSupabaseUnavailableMessage)) return event;

  // event.timestamp er sekunder; den rigtige hændelsestid vinder over "nu".
  const occurredAt = Number.isFinite(event.timestamp) ? new Date(event.timestamp * 1000) : now;
  event.fingerprint = ["supabase-unavailable", copenhagenDateString(occurredAt)];
  return event;
}

// CYCLINGZONE-CB: beskeden "Supabase unavailable (HTML error page)" siger hverken, hvilken
// status databasen svarede, eller hvor mange forsøg der blev gjort. Fetch-wrapperen lægger
// begge dele i en brødkrumme på det samme request, og den nyeste kopieres til fejlens tags.
const SUPABASE_FAILURE_CATEGORY = "supabase.fetch";
const SUPABASE_FAILURE_MAX_AGE_S = 10;
// Samme udfald uden HTML-side; de samles ikke i nedbrudsklassen, men skal have status med.
const GATEWAY_MESSAGE_RE = /\bbad gateway\b|\bgateway time-?out\b|acquiring connection from connection pool/i;

/** @param {{ table: string, method: string, status: number, attempts: number }} failure */
export function noteSupabaseFailure({ table, method, status, attempts }) {
  if (!enabled) return;
  Sentry.addBreadcrumb({
    category: SUPABASE_FAILURE_CATEGORY,
    level: "warning",
    message: `${method} ${table}`,
    data: { status, attempts },
  });
}

export function applySupabaseFailureTags(event) {
  if (!event || typeof event !== "object") return event;
  const messages = [event.message, ...(event.exception?.values || []).map((value) => value?.value)];
  const message = messages.find((text) => isSupabaseUnavailableMessage(text) || GATEWAY_MESSAGE_RE.test(text || ""));
  if (!message) return event;

  const occurredAt = Number.isFinite(event.timestamp) ? event.timestamp : Date.now() / 1000;
  // I baggrundsjob deler alle kald brødkrummer; en gammel hører ikke til denne fejl.
  const recent = (event.breadcrumbs || []).filter((item) => item?.category === SUPABASE_FAILURE_CATEGORY
    && item.data && occurredAt - item.timestamp <= SUPABASE_FAILURE_MAX_AGE_S);
  const crumb = recent.at(-1);
  if (!crumb) return event;
  // Er det tvivlsomt, hvilket kald fejlen hører til, er intet tag bedre end et forkert.
  const ownStatus = /Supabase unavailable \((\d{3})\b/.exec(message)?.[1];
  if (recent.some((item) => item.data.status !== crumb.data.status)) return event;
  if (ownStatus && ownStatus !== String(crumb.data.status)) return event;
  event.tags = {
    ...event.tags,
    supabase_status: String(crumb.data.status),
    supabase_attempts: String(crumb.data.attempts),
  };
  return event;
}

export function initSentry() {
  if (enabled || !process.env.SENTRY_DSN) return;

  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || "development",
    release: releaseName(),
    tracesSampleRate: sampleRateFromEnv(),
    ...SENTRY_V10_COMPAT_OPTIONS,
    // #6607: v11 capturer Express-fejl automatisk i integrationen (ved
    // throw-stedet, før vores middleware), og `shouldHandleError` er flyttet
    // hertil fra setupExpressErrorHandler. Samme predicate som errorMiddleware
    // (#5144), så en 4xx aldrig bliver en driftshændelse i Sentry.
    integrations: [Sentry.expressIntegration({ shouldHandleError: shouldReportToSentry })],
    beforeSend(event) {
      // #3052: kog HTML-fejlsider ned FØR gruppering/volumen-guard nedenfor.
      normalizeEventMessages(event);

      const message = event.message || event.exception?.values?.[0]?.value || "";
      if (/rate limit exceeded/i.test(message)) return null;

      // #7917: efter normaliseringen, før grupperingsnøglen til volumen-guarden.
      applySupabaseUnavailableFingerprint(event);
      applySupabaseFailureTags(event);

      // #2900: volumen-guard — se kommentaren ved VOLUME_LIMIT_* ovenfor.
      const groupKey = getEventGroupKey(event);
      const { allow, suppressedInWindow } = defaultVolumeLimiter.check(groupKey);
      if (!allow) {
        if (suppressedInWindow === 1) {
          // Log kun ÉN gang pr. vindue at loftet er nået — Railway-logs koster
          // intet ekstra og forbliver den operationelle synlighed, mens vi
          // netop beskytter Sentry-kvoten mod at blive brændt af gentagelser.
          console.warn(
            `[sentry] volumen-guard: gruppe "${groupKey}" har ramt loftet ` +
            `(${VOLUME_LIMIT_MAX_PER_WINDOW} events / ${VOLUME_LIMIT_WINDOW_MS}ms) — ` +
            `yderligere gentagelser i dette vindue droppes fra Sentry (#2900)`
          );
        }
        return null;
      }
      return event;
    },
  });
  enabled = true;

  process.on("unhandledRejection", (reason) => {
    Sentry.captureException(reason instanceof Error ? reason : new Error(String(reason)));
  });
  process.on("uncaughtException", (error) => {
    Sentry.captureException(error);
  });
}

// #5224: code sidder på selve Error-objektet (toSentryError), men uden en
// ExtraErrorData-integration ser Sentry det IKKE automatisk. Løftet ud som sin
// egen (testbar) funktion, så `captureException` selv forbliver utestet uden
// om `enabled`-flaget (Sentry er altid disabled i test-env).
//
// CodeRabbit (denne PR): kun `code` — se `postgrestFieldsSummary` ovenfor for
// hvorfor `details`/`hint` bevidst ALDRIG forwardes (kan bære rækkeværdier/PII).
export function postgrestExtraFields(error) {
  const extra = {};
  if (!error || typeof error !== "object") return extra;
  if (error.code != null) extra.pg_code = error.code;
  return extra;
}

// context: { tags?, fingerprint?, level?, ...extra }. fingerprint (#2434) tvinger
// Sentry-gruppering — sæt en FAST fingerprint på en aggregeret alarm, så den
// lander i ÉT issue uanset at beskeden/antallet varierer pr. tick (ellers
// splitter Sentry på den variable besked). `level` (#5015) nedgraderer en
// forventet/selv-helende hændelse (fx en netværks-blip der overlevede sine
// retries) fra Sentrys default "error" til "warning", uden at ændre hvordan
// den logges lokalt. Øvrige nøgler ender som `extra` på eventet.
export function captureException(error, context = {}) {
  if (!enabled) return;
  const { tags, fingerprint, level, ...extra } = context;
  const sentryError = toSentryError(error);
  Sentry.captureException(sentryError, {
    // #5224: code/details/hint søgbare i Sentrys "Additional Data", ikke kun
    // begravet i den sammensatte besked-tekst.
    extra: { ...postgrestExtraFields(sentryError), ...extra },
    ...(tags ? { tags } : {}),
    ...(fingerprint ? { fingerprint } : {}),
    ...(level ? { level } : {}),
  });
}

// `options.shouldHandleError` (#5144) gater capture til 5xx med samme status-
// udledning som lib/errorMiddleware.js bruger til selve svaret.
//
// #6607 (Sentry 11): Sentry.setupExpressErrorHandler er deprecated og tager
// ikke længere `shouldHandleError` — den ville capture med Sentrys EGEN
// default-predicate. Primær capture sker nu i expressIntegration (se init
// ovenfor, samme predicate). Denne middleware er backstoppen hvis integrationen
// ikke fik instrumenteret Express (fx Express loadet før init): den capturer
// med VORES predicate, og en fejl integrationen allerede har sendt springes over
// af SDK'et selv (samme Error-objekt capturees kun én gang).
export function setupSentryExpressErrorHandler(app, options = {}) {
  if (!enabled) return;
  const shouldHandleError = options.shouldHandleError ?? shouldReportToSentry;
  app.use(function sentryFallbackErrorHandler(err, _req, _res, next) {
    if (shouldHandleError(err)) {
      Sentry.captureException(err, { mechanism: { type: "auto.middleware.express", handled: false } });
    }
    next(err);
  });
}

// #2077 (#621 punkt 5) — Sentry Cron-heartbeat. Wrap et cron-tick så Sentry ved
// hvornår et tick STARTER og SLUTTER (ok/error). Udebliver et tick (proces død,
// deploy-hang, event-loop blokeret) fyrer Sentry en MISSED-alarm ud fra schedulen
// i monitorConfig — komplementært til stall-watchdog'en, der fanger "tavse" stalls
// mens processen ellers kører fint. No-op når Sentry er disabled (ingen DSN).
export function captureCheckIn(payload, monitorConfig) {
  if (!enabled || typeof Sentry.captureCheckIn !== "function") return undefined;
  return Sentry.captureCheckIn(payload, monitorConfig);
}

// #2892 — valgfri lokal heartbeat-recorder (egen cron_checkins-tabel,
// lib/cronHeartbeat.js). Sentrys basisplan tillader kun 1 aktiv cron-monitor
// (kvote, ikke en fejl); monitorCron er allerede det ENE sted alle ~40
// periodiske jobs i cron.js passerer igennem med (slug, config), så det er
// også det naturlige sted at skrive vores EGEN check-in — uden at kopiere
// logik ind i hvert af cron.js' kaldsteder. Ren DI: sentry.js forbliver
// supabase-fri, recorder-fn'en injiceres udefra af cron.js ved boot
// (setCronHeartbeatRecorder). recordCronCheckIn swallower + logger internt og
// re-throw'er ALDRIG, så der er bevidst ingen ekstra try/catch her.
let cronHeartbeatRecorder = null;
export function setCronHeartbeatRecorder(recorderFn) {
  cronHeartbeatRecorder = recorderFn;
}

/**
 * Returnerer en wrapped async-fn der sender in_progress → ok/error check-ins omkring
 * `fn`. Fejl re-throwes (så trackedTick stadig captureExceptioner). Er Sentry
 * disabled, køres fn direkte uden overhead (men heartbeat-recorderen kaldes
 * stadig — den er Sentry-uafhængig med vilje, se #2892).
 */
export function monitorCron(monitorSlug, fn, monitorConfig) {
  return async (...args) => {
    if (!enabled || typeof Sentry.captureCheckIn !== "function") {
      const result = await fn(...args);
      if (cronHeartbeatRecorder) await cronHeartbeatRecorder(monitorSlug, monitorConfig);
      return result;
    }
    const checkInId = Sentry.captureCheckIn({ monitorSlug, status: "in_progress" }, monitorConfig);
    try {
      const result = await fn(...args);
      Sentry.captureCheckIn({ checkInId, monitorSlug, status: "ok" }, monitorConfig);
      if (cronHeartbeatRecorder) await cronHeartbeatRecorder(monitorSlug, monitorConfig);
      return result;
    } catch (err) {
      Sentry.captureCheckIn({ checkInId, monitorSlug, status: "error" }, monitorConfig);
      throw err;
    }
  };
}

// #621 item 2 — tag request-scoped Sentry-events med user.id efter auth-validation.
// KUN UUID (req.user.id) — ingen email, ingen team-navn, ingen PII (GDPR-safe).
// Sentry v8+ Node-SDK bruger OpenTelemetry-context-isolation per request, så
// Sentry.setUser() inden for en request scopes til den request alene; den
// lækker ikke til parallelle requests. Refs:
// https://docs.sentry.io/platforms/javascript/guides/node/enriching-events/identify-user/
export function setSentryUser(userId) {
  if (!enabled || !userId) return;
  Sentry.setUser({ id: userId });
}
