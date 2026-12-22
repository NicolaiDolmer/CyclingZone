// Single choke-point for sending a retention-loop email (#2725). Every cron
// sweep (welcome/day1/race_digest) calls sendLoopEmail instead of touching
// Resend directly, so flag/dedupe/prefs gating and email_log bookkeeping
// live in exactly one place.
//
// Gate order (each one short-circuits the rest):
//   1. flag off (per-type, #2853 — readEmailLoopStage(supabase, type), with
//      fallback to the legacy shared flag when the type's own key is unset)
//                           -> {skipped:"flag_off"}, no email_log row at all.
//   2. dedupe_key already logged WITH A BLOCKING STATUS -> {skipped:"dedupe"}
//      (idempotent retries). #2853: "blocking" is sent/delivered/bounced/
//      complained plus a 'failed' row the retry drain still owns — a dry_run
//      row never blocks the real send (see dedupeBlocksSend below).
//   3. email_prefs opt-out (type or master "all") -> {skipped:"prefs"}.
//   4. flag dry_run         -> logs status "dry_run", never calls Resend.
//   5. flag on              -> sends via Resend, idempotencyKey = dedupe_key.
//
// Resend send failures are handled INSIDE this function (log "failed" +
// Sentry for permanent failures) and never thrown — a bad send for one user
// must never abort the rest of a sweep. Precondition errors (missing params,
// DB read failures, missing secrets while stage=on) DO throw; callers
// isolate those per-user with their own try/catch, matching the house sweep
// pattern (see academyHealSweep.js / checkDebtWarnings in cron.js).
//
// #3600: a Resend failure classified "retryable" (5xx/network/rate-limit) is
// NOT dropped after the single attempt above — it's scheduled for retry via
// email_log.next_attempt_at/retry_payload, drained by emailRetrySweep.js on
// a 5-min cadence (mirrors backend/lib/discordWebhookOutbox.js's #3545
// pattern 1:1). "permanent" failures (bad address, invalid API key,
// validation error) are never retried — same distinction as
// discordWebhookDelivery.js's classifyWebhookFailure. Sentry fires
// immediately for permanent failures (same as before #3600); for retryable
// failures it's deferred to the point the retry sweep actually gives up
// (exhausted attempts), so a few seconds of Resend flakiness no longer looks
// like a lost email.

import { Resend } from "resend";
import { readEmailLoopStage } from "./emailLoopFlag.js";
import { isEmailTypeEnabled } from "./emailPrefs.js";
import { captureException } from "./sentry.js";

export const FROM_ADDRESS = "Cycling Zone <updates@cyclingzone.org>";

let resendSingleton = null;

// Lazy + memoized so importing this module never requires RESEND_API_KEY to
// be set (tests, dry_run/off-only environments). Constructed fresh only once
// per process; tests inject their own fake client via `resendFactory` instead
// of touching this singleton.
export function getResendClient() {
  if (resendSingleton) return resendSingleton;
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("sendLoopEmail: RESEND_API_KEY not set");
  resendSingleton = new Resend(apiKey);
  return resendSingleton;
}

// Backoff schedule per attempt-number (1-indexed), last value repeats.
// Total horizon ≈ 27h — identical schedule to discord_webhook_outbox's
// RETRY_SCHEDULE_MS (#3545), reused deliberately so operators only have to
// remember one retry cadence across the codebase.
const RETRY_SCHEDULE_MS = [
  5 * 60 * 1000, // +5 min
  15 * 60 * 1000, // +15 min
  60 * 60 * 1000, // +1 h
  3 * 60 * 60 * 1000, // +3 h
  6 * 60 * 60 * 1000, // +6 h
  8 * 60 * 60 * 1000, // +8 h
  8 * 60 * 60 * 1000, // +8 h
];

export const MAX_EMAIL_ATTEMPTS = RETRY_SCHEDULE_MS.length + 1;

export function nextEmailAttemptDelayMs(attempts) {
  const index = Math.min(Math.max(attempts - 1, 0), RETRY_SCHEDULE_MS.length - 1);
  return RETRY_SCHEDULE_MS[index];
}

/**
 * Classify a Resend send failure by its HTTP status code (error.statusCode —
 * null for a network-level failure). Mirrors
 * discordWebhookDelivery.js's classifyWebhookFailure 1:1: 429/5xx/network are
 * transient and worth retrying, 4xx (config/content: bad address, invalid
 * API key, validation) is a persistent problem a retry cannot fix.
 */
export function classifyEmailFailure(statusCode) {
  if (statusCode === 429) return { kind: "retryable", reason: "rate-limited" };
  if (statusCode == null) return { kind: "retryable", reason: "network" };
  if (statusCode >= 500) return { kind: "retryable", reason: "resend-5xx" };
  if (statusCode >= 400) return { kind: "permanent", reason: "config-error" };
  return { kind: "retryable", reason: `http-${statusCode}` };
}

/**
 * The single Resend API call, factored out so both the first attempt
 * (sendLoopEmail below) and the retry sweep (emailRetrySweep.js) build the
 * exact same request — headers, idempotencyKey — from a rendered email.
 */
export async function sendViaResend({ resend, to, subject, html, text, unsubscribeUrl, dedupeKey }) {
  // #2853: Reply-To gør at en spiller kan svare direkte paa en loop-mail.
  // From-adressen (updates@) er en no-reply-postkasse; uden Reply-To lander et
  // svar i intetheden. Env-variablen laeses ved KALDSTID (ikke ved modul-load),
  // saa retry-sweepen faar samme adresse uden en genstart, og saa en usat
  // variabel bare betyder "uaendret adfaerd" — intet kaster.
  //
  // Feltet SKAL hedde `replyTo` (camelCase). resend@6's
  // parseEmailToApiOptions er en whitelist der oversaetter SDK-felter til
  // wire-felter (replyTo -> reply_to); et caller-sat `reply_to` staar ikke i
  // den whitelist og bliver tavst smidt vaek. Fund 8/9 (review-runde 2):
  // EMAIL_REPLY_TO havde derfor NUL effekt paa de faktisk afsendte mails.
  const replyTo = (process.env.EMAIL_REPLY_TO || "").trim();
  return resend.emails.send(
    {
      from: FROM_ADDRESS,
      to: [to],
      subject,
      html,
      text,
      ...(replyTo ? { replyTo: [replyTo] } : {}),
      headers: {
        "List-Unsubscribe": `<${unsubscribeUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    },
    { idempotencyKey: dedupeKey }
  );
}

/**
 * Statusser der betyder "denne mail naaede faktisk Resend". Alle fire
 * blokerer en gen-afsendelse. delivered/bounced/complained skrives af
 * Resend-webhooken (#2853, resendWebhook.js) oven paa den oprindelige 'sent'.
 */
export const SENT_STATUSES = Object.freeze(["sent", "delivered", "bounced", "complained"]);

/**
 * REN: blokerer en eksisterende email_log-raekke en ny afsendelse?
 *
 * #2853 (fund 8/9): tjekket matchede FOER paa dedupe_key alene, uanset status.
 * En dry_run-raekke — hele pointen med dry_run er at verificere targeting UDEN
 * at sende — blokerede derfor den rigtige mail for evigt naar typen blev
 * flippet til "on". Ejeren maatte slette raekker manuelt foer hvert flip.
 *
 * Reglen nu:
 *   sent/delivered/bounced/complained -> blokerer (mailen ER afsendt).
 *   failed MED next_attempt_at        -> blokerer (retry-drainen ejer raekken;
 *                                        en parallel afsendelse ville dublere).
 *   failed UDEN next_attempt_at       -> blokerer OGSAA (terminal: permanent
 *                                        fejl eller opbrugte forsoeg).
 *   dry_run                           -> blokerer ALDRIG.
 *
 * Hvorfor ogsaa den TERMINALE failed-raekke blokerer (CodeRabbit-fund paa denne
 * PR, og en aegte fejl i det foerste udkast): welcome-sweepen tikker hvert 5.
 * minut i 48 timer. Slap en terminal raekke igennem, ville den SAMME permanente
 * fejl blive forsoegt ~576 gange for ét hold — hver gang med en ny Sentry-
 * capture og en ny ops-alarm, og med `attempts` nulstillet til 1 hver gang, saa
 * MAX_EMAIL_ATTEMPTS aldrig ville bide. Det er praecis den alarm-spam hele
 * denne pakke findes for at fjerne. En terminal fejl kan pr. definition ikke
 * loeses ved at proeve igen: den kraever at aarsagen (adresse, noegle,
 * validering) rettes, og derefter at raekken ryddes eksplicit — se runbookens
 * §6.5. Det er ogsaa den adfaerd der stod i #2853-kommentaren ("dedupe kun paa
 * status IN ('sent','failed')") og den adfaerd der gjaldt foer denne PR, saa
 * det er ingen aendring for failed-raekker; det ENESTE der aendrer sig er at
 * dry_run holder op med at blokere.
 *
 * dedupe_key er UNIQUE (database/2026-07-20-2725-email-retention-loop.sql), saa
 * den ikke-blokerende dry_run-raekke kan ikke faa en soesterraekke ved siden af
 * — den OPDATERES i stedet (se writeEmailLogRow nedenfor).
 */
export function dedupeBlocksSend(row) {
  if (!row) return false;
  if (SENT_STATUSES.includes(row.status)) return true;
  return row.status === "failed";
}

/**
 * Skriv email_log-raekken for denne afsendelse: UPDATE hvis der allerede findes
 * en ikke-blokerende raekke paa dedupe_key (i praksis: en dry_run-raekke),
 * ellers INSERT. UNIQUE(dedupe_key) gør en INSERT umulig i det foerste
 * tilfaelde, og en dry_run-raekke maa ikke blive staaende som historik der
 * skjuler den rigtige afsendelse.
 */
async function writeEmailLogRow({ supabase, existingId, row }) {
  if (existingId) {
    return supabase.from("email_log").update(row).eq("id", existingId);
  }
  return supabase.from("email_log").insert(row);
}

export async function sendLoopEmail({
  supabase,
  userId,
  teamId = null,
  type,
  dedupeKey,
  to,
  subject,
  html,
  text,
  unsubscribeUrl,
  readStage = readEmailLoopStage,
  resendFactory = getResendClient,
  captureExceptionFn = captureException,
  // #2853: opsamler til permanente fejl, saa sweepen kan sende ÉN samlet
  // ops-alarm i stedet for én pr. mail (emailOpsAlert.js). Udeladt =
  // uaendret adfaerd (kun Sentry).
  failureCollector = null,
  now = new Date(),
  stage: stageOverride = undefined,
  // #8681: { validThrough: "YYYY-MM-DD", subject, html, text } — en version uden dato, som
  // et gensend bruger efter validThrough (dansk tid). Udeladt = uændret adfærd.
  retryFallback = null,
} = {}) {
  if (!supabase?.from) throw new Error("sendLoopEmail: supabase required");
  if (!userId || !type || !dedupeKey || !to) {
    throw new Error("sendLoopEmail: userId, type, dedupeKey and to are required");
  }

  // #2853: sweepen har allerede laest stage én gang for hele koerslen (den
  // skal bruge den til unsub-URL'en), saa den maa gerne give den videre i
  // stedet for at koste ét app_config-opslag pr. kandidat. Udeladt = uaendret
  // adfaerd (vi laeser selv).
  const stage = stageOverride ?? (await readStage(supabase, type));
  if (stage === "off") return { skipped: "flag_off" };

  const { data: existing, error: dedupeErr } = await supabase
    .from("email_log").select("id, status, next_attempt_at").eq("dedupe_key", dedupeKey).maybeSingle();
  if (dedupeErr) throw new Error(`sendLoopEmail dedupe-check: ${dedupeErr.message}`);
  if (dedupeBlocksSend(existing)) return { skipped: "dedupe" };
  // Ikke-blokerende raekke (dry_run eller doed failed): den OPDATERES nedenfor,
  // fordi dedupe_key er UNIQUE og en INSERT derfor ville fejle.
  const existingId = existing?.id ?? null;

  const { data: userRow, error: userErr } = await supabase
    .from("users").select("email_prefs").eq("id", userId).maybeSingle();
  if (userErr) throw new Error(`sendLoopEmail prefs-lookup: ${userErr.message}`);
  if (!isEmailTypeEnabled(userRow?.email_prefs, type)) return { skipped: "prefs" };

  if (stage === "dry_run") {
    const { error: insertErr } = await writeEmailLogRow({
      supabase,
      existingId,
      row: { user_id: userId, team_id: teamId, email_type: type, dedupe_key: dedupeKey, status: "dry_run" },
    });
    if (insertErr) throw new Error(`sendLoopEmail dry_run log: ${insertErr.message}`);
    return { status: "dry_run" };
  }

  // stage === "on" from here.
  if (!process.env.RESEND_API_KEY) throw new Error("sendLoopEmail: RESEND_API_KEY not set");
  if (!process.env.EMAIL_UNSUB_SECRET) throw new Error("sendLoopEmail: EMAIL_UNSUB_SECRET not set");

  const resend = resendFactory();
  const { data, error } = await sendViaResend({ resend, to, subject, html, text, unsubscribeUrl, dedupeKey });

  if (error) {
    const message = error.message ?? String(error);
    const failure = classifyEmailFailure(error.statusCode ?? null);
    const retryable = failure.kind === "retryable";

    const { error: logErr } = await writeEmailLogRow({
      supabase,
      existingId,
      row: {
        user_id: userId, team_id: teamId, email_type: type, dedupe_key: dedupeKey,
        status: "failed", error: message, attempts: 1,
        // #3600: only retryable failures get a next_attempt_at + a snapshot of
        // the rendered email — a permanent failure (bad address, invalid API
        // key, validation) would just fail again identically, so there's
        // nothing to retry and no payload to keep around.
        next_attempt_at: retryable ? new Date(now.getTime() + nextEmailAttemptDelayMs(1)).toISOString() : null,
        retry_payload: retryable ? { to, subject, html, text, unsubscribeUrl, ...(retryFallback ? { fallback: retryFallback } : {}) } : null,
      },
    });
    if (logErr) console.error(`[emailService] failed-log insert error for ${dedupeKey}:`, logErr.message);

    if (retryable) {
      console.warn(`[emailService] send failed (${failure.reason}), queued for retry: ${dedupeKey}`);
    } else {
      // #3600: permanent failures still alarm immediately — same as before,
      // and matching discordNotifier.js's sendWebhook (only retryable
      // failures defer the alarm to the drain's dead-alarm).
      captureExceptionFn(new Error(`email send failed (${type}): ${message}`), {
        tags: { flow: "email-loop", emailType: type, reason: failure.reason },
        extra: { userId, dedupeKey },
      });
      // #2853: og videre til ops-kanalen — men SAMLET pr. sweep-koersel.
      // Opsamleren toemmes af sweepen naar dens loop er faerdigt; her
      // registrerer vi kun. Se emailOpsAlert.js for hvorfor det skel er
      // afgoerende (én alarm pr. mail var netop dry_run-fundet 8/9).
      //
      // KUN den klassificerede aarsag ryger med, ALDRIG Resends raa
      // fejlbesked: en valideringsfejl fra Resend citerer typisk selve
      // modtager-adressen, og ops-kanalen er et bredere publikum end Sentry.
      // Den fulde besked ligger allerede i Sentry-capturen ovenfor og i
      // email_log.error.
      failureCollector?.permanent?.push({ dedupeKey, reason: failure.reason, type, userId });
    }
    return { status: "failed", error: message, retryable };
  }

  const { error: logErr } = await writeEmailLogRow({
    supabase,
    existingId,
    row: {
      user_id: userId, team_id: teamId, email_type: type, dedupe_key: dedupeKey,
      status: "sent", provider_id: data?.id ?? null,
      // En genbrugt raekke (dry_run/doed failed) skal ikke slaebe gammel
      // fejl-/retry-tilstand med over i den nye, vellykkede afsendelse.
      error: null, next_attempt_at: null, retry_payload: null,
    },
  });
  if (logErr) {
    // Send already succeeded — a logging failure here must never look like a
    // send failure. Best-effort visibility only; the dedupe gap this could
    // theoretically open is bounded by Resend's own 24h idempotency window.
    console.error(`[emailService] sent-log insert error for ${dedupeKey}:`, logErr.message);
    captureExceptionFn(new Error(`email_log insert failed after send (${type}): ${logErr.message}`), {
      tags: { flow: "email-loop", emailType: type },
      extra: { userId, dedupeKey },
    });
  }

  return { status: "sent", providerId: data?.id ?? null };
}
