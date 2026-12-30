// Normalisering + retry for Supabase/PostgREST-fejl.
//
// Problem (Sentry 29/6): når Supabase-gatewayen (Cloudflare foran *.supabase.co)
// er nede, returnerer den en HTML-fejlside i stedet for JSON. supabase-js kan
// ikke JSON-parse body'en og lægger hele HTML-dokumentet i `error.message`.
// Vores call-sites kaster `throw new Error(error.message)` → Sentry får ét issue
// PER call-site med en ulæselig titel ("Error: <!DOCTYPE html> ..."). Én outage
// blev til 7 separate issues.
//
// normalizeSupabaseErrorMessage() koger HTML-siden ned til én kort, stabil linje
// ("Supabase unavailable (522 Connection timed out)") så alle call-sites grupperer
// til ÉT læsbart issue. withSupabaseRetry() lader idempotente reads overleve et
// kort, selv-helende gateway-hikke.

// Cloudflares fejlsider har formen:
//   <title>supabase.co | 522: Connection timed out</title>
//   <span class="code-label">Error code 525</span>
//
// #169 (code-scanning js/polynomial-redos): de tidligere `\s*` DIREKTE op ad
// capture-gruppen (`:\s*([^<\n]+?)\s*<`) var flertydige — både `\s*` og `[^<\n]`
// matcher mellemrum, så en fejlside med lange mellemrums-runs og manglende `<`
// gav polynomisk backtracking. Fjernet de to omkringliggende `\s*`; capture-gruppen
// er nu afgrænset af FASTE tegn (`:` og `<`) → lineær. Ledende/afsluttende mellemrum
// trimmes stadig i JS (title[2].trim() nedenfor), så resultatet er uændret.
const CF_TITLE_RE = /\|\s*(\d{3})\s*:([^<\n]+?)</;
const CF_CODE_LABEL_RE = /Error code\s+(\d{3})/i;

// Netværks-/socket-fejl der typisk forsvinder ved et retry.
const TRANSIENT_NETWORK_RE =
  /\b(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|EPIPE)\b|fetch failed|socket hang up|network\s?error|terminated/i;

// Postgres statement/lock-timeout (Sentry 24/7, CYCLINGZONE-3D/3E). Backenden går
// gennem PostgREST's `authenticator`-rolle, som har statement_timeout=8s + lock_timeout=8s.
// Når flere løb afvikler samme etape på samme scheduler-tick, kører flere fulde
// standings-recomputes (seq scan over race_results, 458k rækker pr. 25/7) samtidig →
// enkelte kald sprænger de 8 s og Postgres CANCELLER statementet.
//
// Et cancelleret statement er ALTID rullet tilbage (ingen delvis effekt), og begge
// call-sites bag withSupabaseRetry er idempotente (paginerede reads + samme-payload
// PATCHes). Derfor er et retry både sikkert og næsten altid nok: presset er kortvarigt.
// Uden denne klassificering kastede withSupabaseRetry med det samme — og i race-motoren
// afbrød det etapens berigelse (runs/moments/incidents + træthed) PERMANENT.
const TRANSIENT_DB_TIMEOUT_RE = /canceling statement due to (statement|lock) timeout/i;
// 57014 = query_canceled, 55P03 = lock_not_available (Postgres-klasse 57/55).
const TRANSIENT_DB_TIMEOUT_CODES = new Set(["57014", "55P03"]);

// Supabase-gatewayens bare JSON-5xx (Sentry 2/8, CYCLINGZONE-47, #3180). Når
// gatewayen foran PostgREST fejler UDEN at Cloudflare når at rendere en HTML-side,
// er hele svar-body'en `{"message":"Internal server error."}` — ingen Postgres-kode,
// ingen HTML, intet netværks-token. Ingen af de tre eksisterende klasser fangede den,
// så withSupabaseRetry kastede med 0 retries og afbrød hele auto-prize-sweepet.
//
// Matchet er ANKRET på hele beskeden: PostgREST's egne fejl er altid mere specifikke
// ('permission denied for table "riders"', 'column ... does not exist'), så en fuld-
// streng-match kan ikke maskere en ægte DB-fejl som et transient hikke.
// "Project not specified": Supabases globale gateway, før kaldet er routet til
// projektet (CYCLINGZONE-9A, 11/10 lige efter et deploy; intet i projektets egne logs).
const TRANSIENT_GATEWAY_MESSAGE_RE =
  /^(internal server error|bad gateway|service (temporarily )?unavailable|gateway time-?out|project not specified)\.?$/i;

function extractMessage(error) {
  if (error == null) return "";
  if (typeof error === "string") return error;
  return typeof error.message === "string" ? error.message : "";
}

// #3052: de fleste call-sites kaster `new Error(\`min-kontekst: ${err.message}\`)`,
// så HTML-siden ligger EFTER et præfiks i stedet for at udgøre hele beskeden.
// Find hvor dokumentet starter, så præfikset kan bevares og kun HTML-delen
// erstattes. Returnerer -1 hvis der ikke er noget dokument-start-tag.
//
// Genkendelsen må derfor IKKE være forankret i beskedens start (som den var før
// #3052): `updateStandings: <!DOCTYPE html>…` blev ellers ikke set som en fejlside
// overhovedet, og hele nginx/Cloudflare-siden slap uændret ud som Sentry-titel.
// Dokument-start-tags er utvetydige — en ægte PostgREST-besked indeholder dem ikke.
const HTML_DOC_START_RE = /<!doctype html|<html[\s>]/i;

function looksLikeHtmlErrorPage(message) {
  if (typeof message !== "string") return false;
  return (
    HTML_DOC_START_RE.test(message) ||
    message.includes("cf-error-details") ||
    message.includes("Cloudflare Ray ID")
  );
}

// Koger en HTML-fejlside ned til én kort linje. Forudsætter at input ER en side.
function summarizeHtmlErrorPage(html) {
  const title = html.match(CF_TITLE_RE);
  if (title) {
    return `Supabase unavailable (${title[1]} ${title[2].trim()})`;
  }
  const codeOnly = html.match(CF_CODE_LABEL_RE);
  if (codeOnly) {
    return `Supabase unavailable (${codeOnly[1]})`;
  }
  return "Supabase unavailable (HTML error page)";
}

// Returnerer en kort, grupperbar besked hvis `message` indeholder en HTML-fejlside;
// ellers returneres input uændret (også for ikke-strenge — defensivt).
//
// Et eventuelt præfiks før dokumentet bevares (#3052), så call-site-konteksten
// ikke går tabt: "stall-watchdog seasons: <!DOCTYPE html>…" bliver til
// "stall-watchdog seasons: Supabase unavailable (522 Connection timed out)".
export function normalizeSupabaseErrorMessage(message) {
  if (typeof message !== "string") return message;
  if (!looksLikeHtmlErrorPage(message)) return message;

  const docStart = message.search(HTML_DOC_START_RE);
  if (docStart <= 0) return summarizeHtmlErrorPage(message);

  // Kun HTML-delen erstattes. Præfikset trimmes for det mellemrum der stod
  // umiddelbart før dokumentet, så resultatet ikke får dobbelt-mellemrum.
  const prefix = message.slice(0, docStart).trimEnd();
  const summary = summarizeHtmlErrorPage(message.slice(docStart));
  return prefix ? `${prefix} ${summary}` : summary;
}

// True hvis fejlen er et transient gateway-/netværks-hikke det er værd at retry'e.
export function isTransientSupabaseError(error) {
  // Postgres-koden tjekkes FØR beskeden: PostgREST sender 57014 med en besked der
  // kan variere med lokalisering/version, så koden er det stabile signal.
  const code = error && typeof error === "object" ? error.code : null;
  if (code != null && TRANSIENT_DB_TIMEOUT_CODES.has(String(code))) return true;

  const message = extractMessage(error);
  if (!message) return false;
  if (TRANSIENT_DB_TIMEOUT_RE.test(message)) return true;
  if (TRANSIENT_GATEWAY_MESSAGE_RE.test(message.trim())) return true;
  if (looksLikeHtmlErrorPage(message)) {
    // Cloudflare 5xx (502/504/520-525) = gateway/origin nede → transient.
    const code = (message.match(CF_TITLE_RE) || message.match(CF_CODE_LABEL_RE) || [])[1];
    if (code) return /^5\d\d$/.test(code);
    return true; // HTML-fejlside uden kode → behandl som transient outage
  }
  return TRANSIENT_NETWORK_RE.test(message);
}

// #5452: retry-klassificering for "matview genopfriskes" (ranglisten — se
// database/2026-07-27-3013-refresh-matviews-concurrently.sql, som bevidst kører
// en PLAIN, eksklusiv REFRESH). Snævrere end isTransientSupabaseError ovenfor:
// KUN lock-timeout/statement-cancel (55P03/57014) — IKKE netværks-/gateway-hikke.
// rankings.ts's enkeltkalds-ruter (ikke de paginerede, som allerede går gennem
// withSupabaseRetry via fetchAllRows) skal retry'e PRÆCIS denne klasse, aldrig
// andre transiente fejl.
//
// CodeRabbit (PR #5454): en tidligere version lod ETHVERT status-500-svar uden
// code/message klassificere som lock-timeout, hvilket også ville retry'e et
// ægte, uforklaret 500 fra fx /global?team_id eller /riders?top=5 — begge
// almindelige GET-kald der SKAL kunne bære en rigtig fejlbesked. Den heuristik
// er derfor flyttet til isRaceCountLockTimeoutError() nedenfor og bruges KUN af
// race-count-ruten, som er det ene sted den er sand (HEAD-svar har ingen body).
export function isLockTimeoutError(error) {
  const code = error && typeof error === "object" ? error.code : null;
  if (code != null && TRANSIENT_DB_TIMEOUT_CODES.has(String(code))) return true;
  const message = extractMessage(error);
  return TRANSIENT_DB_TIMEOUT_RE.test(message);
}

// #5452/#5224: race-count er et HEAD-request ({ head: true }) og har derfor
// INGEN body ved fejl, per HTTP-spec — PostgREST/postgrest-js kan kun give os
// et kode- og beskedløst fejlobjekt der. Den faktiske HTTP-status ER stadig
// tilgængelig og er dermed den eneste diagnose der findes for NETOP den
// ruteform — call-sites vedhæfter selv `.status` på fejlen. Brug UDELUKKENDE
// for race-count, aldrig for en almindelig GET (se CodeRabbit-noten ovenfor).
export function isRaceCountLockTimeoutError(error) {
  if (isLockTimeoutError(error)) return true;
  const code = error && typeof error === "object" ? error.code : null;
  const message = extractMessage(error);
  const status = error && typeof error === "object" ? error.status : null;
  return status === 500 && !code && !message;
}

// #5426: `details`/`hint` er BEVIDST udeladt her — PostgREST lægger ofte de
// faktiske rækkeværdier i `details` (fx en unique-constraint-fejl: "Key
// (email)=(bruger@eksempel.dk) already exists"), og `hint` kan citere samme
// data. `code` er et stabilt, dataløst enum-lignende felt (Postgres SQLSTATE
// / PostgREST-kode) og er det eneste af de tre der er sikkert at lade
// overleve på den delte Error-wrapper, som call-sites på tværs af backend/
// sender videre til Sentry via withSupabaseRetry/toSupabaseError. Kun HVAD
// wrapperen sætter på Error-objektet ændres — ingen retry-/klassificerings-
// logik (isTransientSupabaseError m.fl.) er rørt.
function copyDbFields(error, err) {
  if (error && typeof error === "object") {
    if (error.code != null) err.code = error.code;
  }
  return err;
}

// Sikrer et ægte Error-objekt (Supabase returnerer plain { message, code }).
// Bevarer rå besked + code; bruges til ikke-transiente fejl hvor vi ikke vil
// omskrive beskeden men stadig vil garantere en rigtig Error med stacktrace.
function asError(error) {
  if (error instanceof Error) return error;
  return copyDbFields(error, new Error(extractMessage(error) || "Supabase error"));
}

// Pakker et Supabase-fejlobjekt ind i et Error med normaliseret besked. Bevarer
// den oprindelige code/details så debugging stadig kan se PostgREST-koden.
export function toSupabaseError(error) {
  const normalized = normalizeSupabaseErrorMessage(extractMessage(error));
  return copyDbFields(error, new Error(normalized || "Supabase error"));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Kører fn() og retry'er KUN transiente fejl (gateway/netværk). Ikke-transiente
// fejl (permission denied, constraint-violation, ...) kastes med det samme.
// Den endelige fejl kastes med normaliseret besked via toSupabaseError.
export async function withSupabaseRetry(fn, { retries = 2, delayMs = 250, sleepFn = sleep } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isTransientSupabaseError(error)) throw asError(error);
      if (attempt === retries) throw toSupabaseError(error);
      await sleepFn(delayMs * (attempt + 1));
    }
  }
  throw toSupabaseError(lastError);
}

// #7917: ét nedbrud skal give én alarm. Klassen er bevidst snævrere end
// isTransientSupabaseError, som også dækker netværksfejl mod Discord og
// statement-timeouts: de to beskeder her betyder, at selve databasen eller
// gatewayen foran den er utilgængelig. Kaldes efter normaliseringen, så en
// HTML-fejlside allerede er blevet til "Supabase unavailable (...)".
const SUPABASE_UNAVAILABLE_MARKERS = [
  "Supabase unavailable (",
  "Could not query the database for the schema cache",
];

// normalizeSupabaseErrorMessage kender ikke afsenderen og koger enhver HTML-fejlside
// ned til "Supabase unavailable". Alunta og Discords DM-kald lægger svar-body'en
// direkte i beskeden, så deres egne udfald skal holdes uden for klassen.
const OTHER_UPSTREAM_RESPONSE_RE = /\bAlunta [A-Z]+ \S+ -> \d{3}:|\b(?:openDm|postDm) \d{3}:/;

export function isSupabaseUnavailableMessage(message) {
  if (typeof message !== "string") return false;
  if (OTHER_UPSTREAM_RESPONSE_RE.test(message)) return false;
  return SUPABASE_UNAVAILABLE_MARKERS.some((marker) => message.includes(marker));
}

// CYCLINGZONE-CB: samme udfald uden HTML-side. De samles ikke i nedbrudsklassen ovenfor,
// men fejlen i Sentry skal have databasens statuskode med.
const GATEWAY_MESSAGE_RE = /\bbad gateway\b|\bgateway time-?out\b|acquiring connection from connection pool/i;

export function isSupabaseGatewayMessage(message) {
  if (typeof message !== "string" || OTHER_UPSTREAM_RESPONSE_RE.test(message)) return false;
  return isSupabaseUnavailableMessage(message) || GATEWAY_MESSAGE_RE.test(message);
}

// #6105: telemetry-only helper. General application error/retry APIs above stay unchanged.
const CF_PROBLEM_LABELS = new Map([
  [521, "Web server is down"],
  [522, "Connection timed out"],
  [525, "SSL handshake failed"],
]);
const CF_PROBLEM_TYPE =
  "https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-";

// Only a complete Cloudflare Problem Details object, optionally following a
// static call-site label. Never classify arbitrary application JSON by status.
function parseCloudflareProblem(message) {
  if (typeof message !== "string") return null;
  const start = message.indexOf("{");
  if (start < 0) return null;
  const prefix = message.slice(0, start).trim();
  if (prefix && (
    prefix.length > 81 ||
    !prefix.endsWith(":") ||
    !prefix.slice(0, -1).split(":").every((label) => /^ *[a-z][a-z0-9_. -]*$/i.test(label))
  )) return null;
  let problem;
  try {
    problem = JSON.parse(message.slice(start));
  } catch {
    // best-effort: malformed/non-JSON bodies are expected; preserve their message unchanged.
    return null;
  }
  if (
    !problem ||
    Array.isArray(problem) ||
    !CF_PROBLEM_LABELS.has(problem.status) ||
    problem.type !== `${CF_PROBLEM_TYPE}${problem.status}/` ||
    problem.cloudflare_error !== true ||
    problem.error_code !== problem.status ||
    typeof problem.title !== "string" ||
    !problem.title ||
    typeof problem.detail !== "string" ||
    !problem.detail ||
    typeof problem.instance !== "string" ||
    !problem.instance
  )
    return null;
  return { problem, prefix };
}

function summarizeCloudflareProblem({ problem, prefix }) {
  const summary = `Supabase unavailable (${problem.status} ${CF_PROBLEM_LABELS.get(problem.status)})`;
  return prefix ? `${prefix} ${summary}` : summary;
}


export function normalizeSentrySupabaseErrorMessage(message) {
  const parsed = parseCloudflareProblem(message);
  return parsed ? summarizeCloudflareProblem(parsed) : normalizeSupabaseErrorMessage(message);
}
