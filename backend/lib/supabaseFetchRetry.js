// #7675 — fetch-wrapper til createClient({ global: { fetch } }).
//
// Problem (Sentry 4/11): Cloudflare-laget mellem Railway og Supabase returnerede kortvarigt
// en HTML-fejlside (520-525) selvom Supabase' egen edge-log ikke havde nogen 5xx. Ét enkelt
// kald fejlede og spilleren fik en fejl, selvom et nyt forsøg et øjeblik efter ville lykkes.
//
// Wrapperen prøver kun igen hvor det er sikkert:
//   - GET/HEAD (læsninger)
//   - POST med Prefer: resolution=merge-duplicates (upsert: samme payload giver samme tilstand)
// Alt andet (RPC, almindelige inserts, PATCH, DELETE) sendes præcis én gang, så en
// ikke-idempotent skrivning aldrig kan udføres to gange.
//
// Det der prøves igen: Cloudflare-svar (status 520-525) og netværksfejl (fetch kaster).
// #7917: Cloudflare svarer også med JSON, når klienten beder om det, og det gør PostgREST-
// klienten. Statuskoderne bruges kun af Cloudflare, så indholdstypen er ligegyldig.
//
// CYCLINGZONE-CB: læsninger prøves også igen ved 502/504, men kun når svaret kom hurtigt.
// PostgREST svarer selv 504, når den har ventet ca. 10 s på en ledig databaseforbindelse;
// dér ville et nyt forsøg øge presset. Upserts prøves IKKE igen ved 502/504: skrivningen kan
// være lykkedes, og en gentagelse kan overskrive en nyere værdi, der er skrevet imens.
//
// Undgå gange-effekt: PostgREST-klienten (@supabase/postgrest-js 2.120.1) prøver i forvejen
// GET/HEAD igen ved netværksfejl og status 503 og 520 (op til 3 gange). Ligger vi under den og
// også prøver igen på det samme, ganges antallet af forsøg op under et udfald. For læsninger
// dækker wrapperen derfor kun det SDK'et ikke dækker (502, 504 og 521-525), og SDK'ets egne
// gentagelser (X-Retry-Count) trækkes fra vores. Én slags fejl giver højst 3 kald her eller 4 fra
// SDK'et; skifter koden undervejs, er loftet 7 (og det meldte antal forsøg er så et mindstetal). Opgraderes SDK'et til at dække flere koder,
// bør listen herunder følge med.
// Resultater ændres aldrig: lykkes et forsøg, returneres det uændret; slår alle forsøg fejl,
// returneres det sidste svar / den sidste fejl, så normalizeSupabaseErrorMessage ser det samme
// som før.

import { captureException, noteSupabaseFailure } from "./sentry.js";
import { withRowCapAlarm, rowCapAlarmMessage, rowCapAlarmFingerprint } from "./supabaseRowCapAlarm.js";

// #8797: alle backend-klienter går gennem denne fabrik (håndhævet af testen nederst i
// supabaseFetchRetry.test.js), så rækkeloft-alarmen sidder ét sted for hele backend.
function reportRowCap(finding) {
  console.warn(`[row-cap] ${finding.table} (${finding.shape})`);
  captureException(new Error(rowCapAlarmMessage(finding)), {
    level: "warning",
    fingerprint: rowCapAlarmFingerprint(finding),
    tags: { supabase_table: finding.table },
    query_shape: finding.shape,
  });
}

const RETRY_DELAYS_MS = [300, 1000];
const CLOUDFLARE_STATUSES = new Set([520, 521, 522, 523, 524, 525]);
// Prøves kun igen på læsninger, og kun når svaret kom hurtigere end grænsen herunder.
const GATEWAY_READ_STATUSES = new Set([502, 504]);
const GATEWAY_FAST_FAILURE_MS = 5000;
// 503 er SDK'ets, men meldes med, så statuskoden altid kan ses bagefter.
const REPORTED_STATUSES = new Set([502, 503, 504, ...CLOUDFLARE_STATUSES]);
// Pauserne spredes +/- 25 %, så alle kald ikke prøver igen i samme øjeblik.
const JITTER = 0.25;
// Status som PostgREST-klienten selv prøver igen ved læsninger.
const SDK_RETRIED_READ_STATUS = 520;
// SDK'ets egne koder meldes først ved dets sidste forsøg, så et kald, det redder, ikke ligner en fejl.
const SDK_READ_STATUSES = new Set([503, SDK_RETRIED_READ_STATUS]);
const SDK_MAX_RETRIES = 3;

function headerValue(headers, name) {
  if (!headers) return "";
  if (typeof headers.get === "function") return headers.get(name) || "";
  if (Array.isArray(headers)) {
    const hit = headers.find(([key]) => String(key).toLowerCase() === name.toLowerCase());
    return hit ? String(hit[1]) : "";
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) return String(headers[key]);
  }
  return "";
}

function requestMethod(input, init) {
  return String(init?.method || input?.method || "GET").toUpperCase();
}

function requestHeaders(input, init) {
  return init?.headers ?? input?.headers;
}

export function isRetryableRequest(input, init) {
  const method = requestMethod(input, init);
  if (method === "GET" || method === "HEAD") return true;
  if (method !== "POST") return false;
  const url = String(input?.url ?? input ?? "");
  if (url.includes("/rpc/")) return false;
  return /resolution=merge-duplicates/i.test(headerValue(requestHeaders(input, init), "prefer"));
}

function isRetryableResponse(response, isRead, elapsedMs) {
  if (!response) return false;
  if (GATEWAY_READ_STATUSES.has(response.status)) return isRead && elapsedMs < GATEWAY_FAST_FAILURE_MS;
  if (!CLOUDFLARE_STATUSES.has(response.status)) return false;
  return !(isRead && response.status === SDK_RETRIED_READ_STATUS);
}

// Auth og storage går uden om PostgREST-klienten, så dér prøver ingen anden igen.
const NOT_A_TABLE = "(ikke en tabel)";

// Kun tabellens eller funktionens navn; resten af adressen kan bære filtre og id'er.
function tableName(input) {
  const match = /\/rest\/v1\/((?:rpc\/)?\w+)(?=[?#]|$)/.exec(String(input?.url ?? input ?? ""));
  return match ? match[1] : NOT_A_TABLE;
}

function sdkRetryCount(input, init) {
  const count = Number.parseInt(headerValue(requestHeaders(input, init), "x-retry-count"), 10);
  return count > 0 ? count : 0;
}

/** @param {{ table: string, method: string, status: number, attempts: number }} failure */
function reportSupabaseFailure(failure) {
  console.warn(`[supabase-fetch] ${failure.method} ${failure.table}: status ${failure.status} efter ${failure.attempts} forsøg`);
  noteSupabaseFailure(failure);
}

function isStreamBody(init) {
  const body = init?.body;
  return body != null && typeof body !== "string" && !(body instanceof URLSearchParams)
    && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body);
}

export function createSupabaseFetchWithRetry(baseFetch = globalThis.fetch, {
  delaysMs = RETRY_DELAYS_MS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => performance.now(),
  random = Math.random,
  reportFailure = reportSupabaseFailure,
  rowCapReport = reportRowCap,
  rowCapNow = () => Date.now(),
} = {}) {
  const retrying = async function supabaseFetchWithRetry(input, init) {
    const method = requestMethod(input, init);
    const isRead = method === "GET" || method === "HEAD";
    const sdkRetries = sdkRetryCount(input, init);
    const finish = (response, attempts) => {
      const table = tableName(input);
      const sdkRetriesAgain = isRead && table !== NOT_A_TABLE && SDK_READ_STATUSES.has(response?.status) && sdkRetries < SDK_MAX_RETRIES;
      if (REPORTED_STATUSES.has(response?.status) && !sdkRetriesAgain) {
        try {
          reportFailure({ table, method, status: response.status, attempts: attempts + sdkRetries });
        } catch { /* best-effort: meldingen må aldrig ændre svaret */ }
      }
      return response;
    };
    if (!isRetryableRequest(input, init) || isStreamBody(init)) return finish(await baseFetch(input, init), 1);

    const maxRetries = Math.max(0, delaysMs.length - sdkRetries);
    // Ét fælles ur for alle forsøg, så langsomme fejl ikke lægges oven i hinanden.
    const startedAt = now();
    let attempt = 0;
    for (;;) {
      let response;
      /** @type {any} */
      let failure = null;
      try {
        response = await baseFetch(input, init);
      } catch (err) {
        // best-effort: fejlen gemmes og kastes uændret videre når forsøgene er brugt op.
        failure = err;
      }

      // Netværksfejl på læsninger prøves allerede igen af PostgREST-klienten.
      const retryable = failure
        ? !isRead && failure?.name !== "AbortError"
        : isRetryableResponse(response, isRead, now() - startedAt);
      if (!retryable || attempt >= maxRetries || init?.signal?.aborted) {
        if (failure) throw failure;
        return finish(response, attempt + 1);
      }

      if (!failure) {
        // Frigiv forbindelsen før næste forsøg.
        try { await response.arrayBuffer(); } catch { /* best-effort: body er ligegyldig, vi prøver igen */ }
      }
      await sleep(Math.round(delaysMs[attempt] * (1 - JITTER + 2 * JITTER * random())));
      attempt += 1;
    }
  };
  // rowCapReport: null slår alarmen fra (fx tests der selv vil se det rå svar).
  // rowCapNow: alarmens ur til deduplikering; tests injicerer et fast ur (AGENTS 16).
  return rowCapReport ? withRowCapAlarm(retrying, { report: rowCapReport, now: rowCapNow }) : retrying;
}
