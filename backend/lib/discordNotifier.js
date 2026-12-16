/**
 * Cycling Zone — Discord Notifier
 * Sends webhook messages to Discord channels
 * and optionally tags specific users via their Discord ID.
 */

import { createClient } from "@supabase/supabase-js";
import { createSupabaseFetchWithRetry } from "./supabaseFetchRetry.js";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { config } from "dotenv";
import { resolveDmTargetFromInput } from "./discordDmTarget.js";
import { assertDiscordWebhookUrl } from "./urlSafety.js";
import { attemptDmDelivery, isPermanentRecipientFailure } from "./discordDmDelivery.js";
import { clampEmbedPayload } from "./discordEmbedLimits.js";
import { enqueueDm, processDmOutboxDrain } from "./discordDmOutbox.js";
import { recordPermanentDmFailure, clearDmFailureCount } from "./discordDeadConnection.js";
import { captureException as sentryCapture } from "./sentry.js";
import { getOpsWebhookUrl, makeSendOpsWebhook } from "./opsWebhook.js";
import { isDmTypeEnabled } from "./discordDmPrefs.js";
import { resolveDmRecipient } from "./discordDmRecipient.js";
import { renderTypeLabel, renderDmText, renderDmFields } from "./discordDmCopy.js";
import { DEFAULT_LANGUAGE } from "./i18nServer.js";
import { computeResultWebhookUrls } from "./resultWebhookRouting.js";
import { recordDmAttempt } from "./discordDmRateGuard.js";
import { attemptWebhookDelivery } from "./discordWebhookDelivery.js";
import { enqueueWebhook, processWebhookOutboxDrain } from "./discordWebhookOutbox.js";
import { enqueueRaceNotify, processRaceNotifyOutboxDrain } from "./raceNotifyOutbox.js"; // #3624
import { serializeByUrl } from "./discordWebhookQueue.js";
import { isDiscordPlayerDmEnabled } from "./discordPlayerDmSwitch.js"; // #8149

const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: join(__dirname, "../.env"), quiet: true });

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
  global: { fetch: createSupabaseFetchWithRetry() }, // #7917
});

// ── Live-messaging-guard (incident 18/8-2026, #3961) ─────────────────────────
// En lokal staging-backend (Supabase-branch hvor discord_settings/webhook-URLs
// var kopieret med i datasættet) afviklede snapshot-løb og postede 60 re-
// simulerede resultat-embeds til de RIGTIGE spillerkanaler over 75 min. Al
// udgående Discord-kontakt (webhook-posts, DM'er, bot-API) kræver derfor at
// processen beviseligt kører mod prod-databasen — alle andre miljøer no-op'er
// med én advarsel pr. proces. Bevidst override (fx en fremtidig test-guild):
// DISCORD_LIVE_MESSAGING=allow. Guarden sidder i DENNE fils chokepoints
// (sendWebhook/getBotToken/sendDM/webhook-outbox-drain) og IKKE i leverings-
// bibliotekerne (discordWebhookDelivery/-Outbox), så deres injektions-baserede
// tests forbliver guard-frie.
const PROD_SUPABASE_REF = "ghwvkxzhsbbltzfnuhhz";
let liveGuardWarned = false;

/** Pure check — env-injektion KUN til unit-tests; produktion bruger process.env. */
export function isLiveDiscordAllowed(env = process.env) {
  if (env.DISCORD_LIVE_MESSAGING === "allow") return true;
  return (env.SUPABASE_URL || "").includes(PROD_SUPABASE_REF);
}

function liveDiscordBlocked(kind) {
  if (isLiveDiscordAllowed()) return false;
  if (!liveGuardWarned) {
    liveGuardWarned = true;
    console.warn(
      `[discord:live-guard] SUPABASE_URL er ikke prod — ${kind} og al anden udgående Discord er slået fra i dette miljø (sæt DISCORD_LIVE_MESSAGING=allow for bevidst override)`
    );
  }
  return true;
}

// Color codes for different event types
const COLORS = {
  auction_new:          0xe8c547, // gold
  auction_outbid:       0xe74c3c, // red
  auction_won:          0x2ecc71, // green
  transfer_offer:       0x3498db, // blue
  transfer_accepted:    0x2ecc71, // green
  transfer_rejected:    0xe74c3c, // red
  transfer_completed:   0x2ecc71, // green
  swap_completed:       0x1abc9c, // teal
  season_started:       0x9b59b6, // purple
  season_ended:         0x95a5a6, // grey
  watchlist_rider_auction: 0xe8c547, // gold
  board_update:         0x3498db, // blue
  board_critical:       0xe74c3c, // red
  // #3400: race/stage-result digest DM (max 1/day/manager, see discordRaceDigestSweep.js).
  race_result_digest:   0x2ecc71, // green
};

// #2520 gjorde Discord-labels EN-first. #4734 flyttede dem til
// backendMessages.discord.typeLabel.* (emoji bliver i discordDmCopy.js), saa en
// DM til en manager med users.language = "da" faar dansk type-praefiks.

// #2997: supabase-js KASTER ikke — en fejlet routing-læsning returnerer bare
// { data: null, error }, og uden `error` bundet ser den ud PRÆCIS som "ingen
// kanal konfigureret". Beskeden falder så tilbage til default-webhooken (eller
// forsvinder helt) uden en linje nogen steder — samme fejlklasse som #2861.
// RETNING: Discord-routing er en NOTIFIKATIONS-sti. En tabt config-læsning må
// aldrig vælte den spilhandling der udløste beskeden, så vi rapporterer og
// falder tilbage — vi kaster ikke. Opslagene bruger maybeSingle() (samme mønster
// som getResultWebhooksAndLabel nedenfor), så "ingen række konfigureret" ikke
// bliver til en PGRST116-fejl vi rapporterer som støj.
function reportDiscordConfigReadError(error, table, extra = {}) {
  if (!error) return;
  console.error(`[discord-config] ${table} lookup failed:`, error.message);
  sentryCapture(error, { tags: { flow: "discord", stage: "config-read", table }, ...extra });
}

/**
 * Get the default webhook URL from settings
 */
export async function getDefaultWebhook() {
  const { data, error } = await supabase
    .from("discord_settings")
    .select("webhook_url")
    .eq("is_default", true)
    .maybeSingle();
  reportDiscordConfigReadError(error, "discord_settings", { lookup: "default-webhook" });
  return data?.webhook_url || process.env.DISCORD_WEBHOOK_URL || null;
}

/**
 * Get webhook URL by type (e.g. 'transfer_history'), falls back to default
 */
async function getWebhookByType(type) {
  const { data, error } = await supabase
    .from("discord_settings")
    .select("webhook_url")
    .eq("webhook_type", type)
    .limit(1)
    .maybeSingle();
  reportDiscordConfigReadError(error, "discord_settings", { lookup: "webhook-by-type", webhookType: type });
  return data?.webhook_url || await getDefaultWebhook();
}

/**
 * Resultat-webhook for et løb (#2153, ændret #4999): KUN gruppe-kanalen
 * (league_division_id-match). Division-samlekanalerne (tier-match +
 * is_summary, fx results-d2/d3/d4) fik tidligere også hver post (#2153,
 * 2026-07-03) — ejeren droppede det 7/9 for at skære støj i Discord (#4999).
 * Falder tilbage til default-webhooken hvis der slet ikke er konfigureret en
 * gruppekanal endnu (fx før wiring er færdig), så resultater ikke tavst
 * forsvinder.
 */
export async function getResultWebhooks(leagueDivisionId) {
  const { urls } = await getResultWebhooksAndLabel(leagueDivisionId);
  return urls;
}

/**
 * #3897: samme routing som getResultWebhooks, men returnerer OGSÅ puljens
 * spillervendte label (league_divisions.label, fx "Division 3 — A") til
 * embed'et. label er null når leagueDivisionId mangler eller ikke findes —
 * kaldere skal udelade pulje-identifikationen i det tilfælde (ingen
 * tvetydighed).
 */
export async function getResultWebhooksAndLabel(leagueDivisionId) {
  let groupUrl = null;
  let label = null;
  if (leagueDivisionId) {
    const { data: group, error: groupError } = await supabase
      .from("discord_settings")
      .select("webhook_url")
      .eq("league_division_id", leagueDivisionId)
      .limit(1)
      .maybeSingle();
    reportDiscordConfigReadError(groupError, "discord_settings", { lookup: "group-webhook", leagueDivisionId });
    groupUrl = group?.webhook_url || null;

    // #4999: tier/is_summary-opslaget (division-samlekanalen) er droppet —
    // vi henter stadig kun label'et til embed'ets pulje-identifikation.
    const { data: ld, error: ldError } = await supabase
      .from("league_divisions")
      .select("label")
      .eq("id", leagueDivisionId)
      .maybeSingle();
    reportDiscordConfigReadError(ldError, "league_divisions", { lookup: "division-label", leagueDivisionId });
    label = ld?.label || null;
  }
  const urls = computeResultWebhookUrls({
    groupUrl,
    defaultUrl: await getDefaultWebhook(),
  });
  return { urls, label };
}

/**
 * Send a Discord webhook message.
 *
 * #2882: leveringen (inkl. retry på 429/5xx/netværksfejl, respekterer
 * Discords retry_after) og pr.-URL-serialisering bor i discordWebhookDelivery.js
 * + discordWebhookQueue.js — se de moduler for rod-årsag + design-valg. Denne
 * funktion er stadig tynd: den beholder sit oprindelige signatur
 * (`sendWebhook(url, payload)`) for de ~10 eksisterende kaldere, og tilføjer et
 * valgfrit 3. argument (`fetchFn`/`sleepFn`/`captureExceptionFn`) KUN til test-
 * injektion — ingen produktions-kalder sætter det.
 *
 * #3545: retryable fejl der overlever de inline-forsøg lægges nu i
 * discord_webhook_outbox i stedet for kun at blive capture't og droppet — se
 * discordWebhookOutbox.js for rod-årsag (3 sek inline-tålmodighed kan ikke
 * overleve et Discord-5xx-udfald på minutter). Inline-loftet er uændret.
 *
 * @param {string} webhookUrl
 * @param {object} payload
 * @param {{fetchFn?: typeof fetch, sleepFn?: Function, captureExceptionFn?: Function, enqueueOnFailure?: boolean, enqueueWebhookFn?: Function}} [opts]
 *   `enqueueOnFailure:false` bruges af outbox-drainens EGEN dead-alarm, så en
 *   fejlende alarm ikke lægger sig selv i outbox'en igen (uendelig vækst).
 * @returns {Promise<boolean>} true når beskeden er afleveret eller lagt i outbox'en,
 *   ellers false (#8101). Kaster stadig aldrig; kaldere der ignorerer svaret er uændrede.
 */
export async function sendWebhook(webhookUrl, payload, {
  fetchFn = fetch,
  sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  captureExceptionFn = sentryCapture,
  enqueueOnFailure = true,
  enqueueWebhookFn = enqueueWebhook,
} = {}) {
  if (!webhookUrl) return false;
  if (liveDiscordBlocked("webhook-post")) return false;
  try {
    const safeWebhookUrl = assertDiscordWebhookUrl(webhookUrl);
    // #2882: kø'et pr. URL, så samtidige kaldere (overlappende cron-ticks,
    // parallelle admin-kald) aldrig sender en byge af POSTs til SAMME webhook —
    // forskellige URLs (gruppe- vs. tier-samlekanal) kører stadig uafhængigt.
    const result = await serializeByUrl(safeWebhookUrl, () =>
      attemptWebhookDelivery({ webhookUrl: safeWebhookUrl, payload, fetchFn, sleepFn })
    );
    if (!result.ok) {
      const statusLabel = result.status ?? "network";
      console.error(
        `Discord webhook failed after ${result.attempts} attempt(s): ${statusLabel} ${result.error}`
      );
      if (result.failure?.kind === "permanent") {
        // #2395: en 4xx (≠429) = webhooken er død/fejlkonfigureret (slettet kanal,
        // forkert id) — en PERSISTENT fejl der ellers tavst stopper alle resultat-
        // posteringer.
        captureExceptionFn(new Error(`Discord webhook ${result.status} (persistent config/routing error)`), {
          tags: { lib: "discordNotifier", status: String(result.status) },
        });
      } else {
        // #2882: retryable fejl (429 rate-limit / 5xx / netværk) overlevede ALLE
        // forsøg attemptWebhookDelivery gjorde (evt. `deferred` hvis Discords
        // retry_after oversteg inline-loftet). Dette er PRÆCIS den klasse fejl
        // der før forsvandt tavst med kun console.error — root-cause for 24/7-
        // hændelsen hvor 1 af 4 tier-3-resultatposter manglede.
        //
        // #3545: beskeden er ikke længere tabt her — den lægges i outbox'en og
        // genforsøges over ~27 timer. Sentry-capturen flyttes tilsvarende til
        // det tidspunkt hvor beskeden REELT er tabt (outbox → dead), så en
        // 3-sekunders 5xx-krusning ikke længere ser ud som datatab. Fejler
        // selve enqueue'en, capturer vi med det samme — så falder vi tilbage
        // til den gamle (synlige) adfærd i stedet for at fejle tavst.
        const { enqueued } = enqueueOnFailure
          ? await enqueueWebhookFn({
              supabase,
              webhookUrl: safeWebhookUrl,
              payload,
              lastStatus: result.status ?? null,
              lastError: result.error,
              captureExceptionFn,
            })
          : { enqueued: false };

        if (!enqueued) {
          captureExceptionFn(
            new Error(`Discord webhook dropped after ${result.attempts} attempt(s): ${statusLabel} (${result.failure?.reason || "unknown"})`),
            {
              tags: { lib: "discordNotifier", status: String(statusLabel), reason: result.failure?.reason || "unknown" },
              extra: { attempts: result.attempts, deferred: !!result.failure?.deferred, enqueued: false },
            }
          );
        } else {
          console.log(
            `📮 Discord webhook lagt i outbox efter ${result.attempts} forsøg (${statusLabel}) — genforsøges af drain-cronen`
          );
          return true;
        }
      }
    }
    return result.ok === true;
  } catch (err) {
    // best-effort: fejl i selve URL-safety-tjekket (assertDiscordWebhookUrl)
    // lander her og må ikke vælte kalderen. Den egentlige HTTP-levering
    // (inkl. retry på 429/5xx/netværk) sker i attemptWebhookDelivery ovenfor
    // og kaster IKKE — den slags fejl rammer derfor ikke denne catch længere.
    console.error("Discord webhook error:", err.message);
    return false;
  }
}

// ── Ops-alarm-kanal (#2077) ───────────────────────────────────────────────────
// Kritiske backend-alarmer (stall-watchdog, sæson-count-anomali, bot-token-drift,
// DM-outbox-død) routes til en privat #ops-kanal via DISCORD_OPS_WEBHOOK_URL med
// @mention (DISCORD_OPS_MENTION). getOpsWebhook falder gracefully tilbage til
// default-webhooken indtil ops-kanalen er provisioneret, så intet regesserer.

/** Ops-webhook-URL (DISCORD_OPS_WEBHOOK_URL → fallback default). */
export async function getOpsWebhook() {
  return getOpsWebhookUrl(getDefaultWebhook);
}

/** sendWebhook der auto-prepender ops-@mention (DISCORD_OPS_MENTION). */
export const sendOpsWebhook = makeSendOpsWebhook(sendWebhook);

/** #9031: samme digest-gate som sendOpsWebhook, men uden at prepende @mention (mail-alarmerne styrer selv mention). */
export const sendOpsWebhookNoMention = makeSendOpsWebhook(sendWebhook, () => null);

// ── Discord DM (Bot REST) ─────────────────────────────────────────────────────
// Requires DISCORD_BOT_TOKEN in env. Bot must share a server with recipient
// and recipient must have "Allow DMs from server members" enabled.

const DISCORD_API = "https://discord.com/api/v10";

// #8149: hovedafbryderen for bottens private beskeder (se discordPlayerDmSwitch.js).
// Læses først i sendDM, drainDiscordDmOutbox og sendTestDM. Udskiftelig kun i
// tests, så de ikke rammer netværket gennem modulets egen supabase-klient.
let playerDmEnabled = () => isDiscordPlayerDmEnabled(supabase);

/** Kun til tests: erstat kontakt-læseren. Returnerer en funktion der gendanner. */
export function __setPlayerDmSwitchForTests(fn) {
  const previous = playerDmEnabled;
  playerDmEnabled = fn;
  return () => { playerDmEnabled = previous; };
}

// Bot-token kan komme under to navne: production-Railway sætter historisk
// DISCORD_BOT_TOKEN, mens den kanoniske MCP/scripts-konvention (og
// docs/DISCORD_MCP_SETUP.md) bruger DISCORD_TOKEN. Accepter begge så ét token
// under ét navn virker overalt — uden navne-mismatch der tavst dræber DMs
// (2026-06-03: prod-DMs fejlede med 401 fordi token lå under forkert navn).
export function getBotToken() {
  // Live-guard: uden prod-DB må bot-API'et (DM'er, rolle-sync, token-check)
  // ikke røres — null-token-stierne håndterer det gracefully hos alle kaldere.
  if (liveDiscordBlocked("bot-API")) return null;
  return process.env.DISCORD_BOT_TOKEN || process.env.DISCORD_TOKEN || null;
}

// Recipient + per-type prefs resolution moved to ./discordDmRecipient.js
// (client-injectable, unit-testable). notifyDiscordDM applies the per-type gate
// via isDmTypeEnabled from ./discordDmPrefs.js.

// #203: DM-routing kan styres via DISCORD_DM_TARGET env-var.
//   webhook       → ægte Discord DM via bot (default, bagudkompat)
//   stdout        → struktureret log-line, ingen netværksopkald (smoke-test grep'er logs)
//   test-channel  → embed til DISCORD_TEST_CHANNEL_WEBHOOK_URL (staging-aggregat)
// Test-konti (teams.is_test_account = true) tvinger ALTID stdout — så smoke-tests
// aldrig spammer ægte managers selv hvis env-var er sat forkert.
// Pure helper bor i ./discordDmTarget.js så unit-tests kan importere uden at trigge
// SupabaseClient-init (Node 20 + supabase-realtime-js websocket-factory issue).

async function resolveDmTarget(teamId) {
  let isTestAccount = false;
  if (teamId) {
    // #2997: en tabt læsning her ville give isTestAccount=false, altså DM til den
    // ÆGTE manager fra et smoke-test-run. Rapportér, men fald tilbage til den
    // eksisterende default frem for at kaste — retningen for hele denne fil.
    const { data: team, error: teamError } = await supabase
      .from("teams")
      .select("is_test_account")
      .eq("id", teamId)
      .maybeSingle();
    reportDiscordConfigReadError(teamError, "teams", { lookup: "dm-target-test-account", teamId });
    isTestAccount = !!team?.is_test_account;
  }
  return resolveDmTargetFromInput({
    envValue: process.env.DISCORD_DM_TARGET,
    isTestAccount,
  });
}

async function openDmChannel(discordId, botToken) {
  const res = await fetch(`${DISCORD_API}/users/@me/channels`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ recipient_id: discordId }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`openDm ${res.status}: ${text}`);
  }
  const data = await res.json();
  return data.id;
}

async function postDm(channelId, botToken, payload) {
  const res = await fetch(`${DISCORD_API}/channels/${channelId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`postDm ${res.status}: ${text}`);
  }
}

/**
 * Send a raw payload as DM to a Discord user (best-effort, never throws).
 *
 * #449: silent return-pattern fjernet — vi logger nu hvorfor vi springer over
 * (mangler bot-token, mangler discord_id) så Railway-logs kan vise om DMs
 * fejler pga. config (token mangler/roteret) eller data (user uden discord_id).
 *
 * #1115: ét-forsøg-og-drop erstattet med retry + outbox. Rod-årsag 9/6: Discord
 * 429'ede Railways delte egress-IP (token var gyldigt), og den gamle sendDM
 * droppede DM'en permanent efter ét forsøg med kun console.error som spor.
 * Nu: inline-retry (respekterer retry_after) → retryable fejl ender i
 * discord_dm_outbox (drain-cron hvert 5. min, backoff op til ~27h) → permanent
 * token-fejl alarmerer via Sentry i stedet for at fejle tavst.
 *
 * @returns {Promise<boolean>} true kun hvis DM'en blev leveret synkront nu.
 *   false ved manglende token/id, outbox-kø eller permanent fejl. #2571:
 *   bruges af notifyDiscordDM til at tælle et forsøg efter det FAKTISKE
 *   udfald i stedet for at antage levering blot fordi en modtager blev fundet.
 */
export async function sendDM(discordId, payload) {
  // #8149: hovedafbryderen allerførst. Slukket = ingen privat besked, ingen
  // outbox-række og ingen token-advarsel pr. kald (botten kan være fjernet).
  if (!(await playerDmEnabled())) return false;
  // Live-guard FØR token-tjekket: i et blokeret miljø skal en DM droppes stille
  // (én procesvid advarsel), ikke udløse per-kald token-warns eller outbox-kø.
  if (liveDiscordBlocked("DM")) return false;
  const botToken = getBotToken();
  if (!botToken) {
    console.warn("[discord-dm:skip] DISCORD_BOT_TOKEN/DISCORD_TOKEN ikke sat — DM ikke sendt", { discordId: discordId ? "set" : "missing" });
    return false;
  }
  if (!discordId) {
    console.warn("[discord-dm:skip] discordId mangler — DM ikke sendt");
    return false;
  }

  const result = await attemptDmDelivery({ discordId, payload, botToken });
  if (result.ok) {
    // #3130: en leveret DM gør fejlserien "afbrudt" — tærsklen tæller PÅ HINANDEN
    // FØLGENDE fejl, så en enkelt gammel 403 ikke akkumulerer over måneder.
    // No-op server-side for de ~alle brugere uden fejl/afkoblings-historik.
    const cleared = await clearDmFailureCount({ supabase, discordId });
    if (cleared.error) {
      // Slår nulstillingen fejl, akkumulerer tælleren hen over LEVEREDE beskeder
      // og kan afkoble en bruger hvis kobling er sund — altså præcis den
      // invariant featuren hviler på. Må ikke fejle tavst.
      console.error("[discord-dm:reset-failed] could not reset DM failure counter", {
        discordId,
        error: cleared.error,
      });
      sentryCapture(new Error(`Discord DM failure-counter reset failed: ${cleared.error}`), {
        tags: { component: "discord-dm" },
      });
    }
    return true;
  }

  if (result.failure?.kind === "retryable") {
    console.warn("[discord-dm:outbox] DM kunne ikke leveres nu — lagt i outbox", {
      discordId,
      status: result.status,
      reason: result.failure.reason,
      attempts: result.attempts,
    });
    await enqueueDm({
      supabase,
      discordId,
      payload,
      lastStatus: result.status,
      lastError: result.error,
      captureExceptionFn: sentryCapture,
    });
    return false;
  }

  // Permanent fejl deler sig i to: er den VORES ('token-invalid' = token roteret,
  // 'payload-rejected' = embed afvist af Discord) → error + Sentry-alarm, for den
  // er actionable og rammer alle modtagere samtidig. Er den modtagerens
  // (403/400 fra openDm) → warn, IKKE error: forventet og ikke-actionable pr.
  // bruger, og error-severity druknede ægte fejl i loggen + Sentry (#2189, samme
  // mønster som #2169).
  //
  // Betingelsen er bevidst det NEGEREDE modtager-prædikat og ikke en hardkodet
  // reason: da 'payload-rejected' blev tilføjet, ville en `=== "token-invalid"`
  // have sendt vores egen payload-fejl ned i modtager-grenen og afkoblet spillere
  // for en bug i vores kode. Forward-guarden i
  // discordDeadConnectionCallSites.test.js håndhæver det.
  if (!isPermanentRecipientFailure(result.failure?.reason)) {
    console.error("[discord-dm:error] sendDM failed permanent (infra)", {
      discordId,
      status: result.status,
      reason: result.failure?.reason,
      step: result.failure?.step,
      error: result.error,
    });
    sentryCapture(new Error(`Discord DM fejlede permanent (${result.failure?.reason ?? "ukendt"}): ${result.error}`), {
      tags: { component: "discord-dm" },
      extra: { status: result.status, step: result.failure?.step },
    });
  } else {
    console.warn("[discord-dm:undeliverable] modtager kan ikke modtage DM — dropper", {
      discordId,
      status: result.status,
      reason: result.failure?.reason,
      step: result.failure?.step,
      error: result.error,
    });
    // #3130: 'recipient-blocked' (403/kode 50278) betyder typisk at spilleren har
    // forladt vores Discord-server. Tæl op og afkobl efter N i træk, så han ser
    // "genforbind" i indstillingerne i stedet for tavshed — og vi holder op med
    // at brænde et spildt API-kald pr. notifikation.
    // #3483: 'bad-request' (400/404 fra openDm, kode 50033 "Invalid Recipient(s)")
    // er samme døde kobling og tæller på samme tæller. Vores egne permanente
    // fejl ('token-invalid', 'payload-rejected') når aldrig hertil — de tages i
    // if-grenen ovenfor, netop så en bug hos os ikke afkobler spillere.
    await recordDeadConnection(discordId);
  }
  return false;
}

/**
 * Tæl en permanent modtager-fejl op og log en auto-afkobling.
 * Fælles for direkte sendDM og outbox-drain, som rammer samme tilstand.
 *
 * Bevidst kun console.warn ved afkobling — ikke en Sentry-error. #2189 fjernede
 * netop error-severity på denne fejlklasse, fordi den er forventet og
 * ikke-actionable pr. bruger. Selve afkoblingen er systemets normale, korrekte
 * respons, ikke en hændelse der kræver indgriben.
 */
async function recordDeadConnection(discordId) {
  const outcome = await recordPermanentDmFailure({
    supabase,
    discordId,
    captureExceptionFn: sentryCapture,
  });
  if (outcome.disconnected) {
    console.warn("[discord-dm:auto-disconnect] released dead Discord link after consecutive failures (#3130)", {
      discordId,
      userId: outcome.userId,
      failures: outcome.count,
    });
  }
  return outcome;
}

/**
 * Drain af discord_dm_outbox — kaldes fra cron hvert 5. minut (#1115).
 * Leverer forfaldne pending-DMs igen; markerer opgivne rækker 'dead' og
 * alarmerer aggregeret via webhook + Sentry (forward-guard mod tavs DM-død).
 */
export async function drainDiscordDmOutbox({ now = new Date() } = {}) {
  // #8149: slukket kontakt = ingen gentagelser. Rækkerne røres ikke (ingen
  // markeres døde, ingen død-alarm), så intet går tabt, hvis den tændes igen.
  if (!(await playerDmEnabled())) {
    return { processed: 0, sent: 0, rescheduled: 0, dead: 0, skippedReason: "discord_player_dm_off" };
  }
  const botToken = getBotToken();
  if (!botToken) {
    // Token-mangel fanges allerede af runDiscordBotTokenCheck — skip stille her.
    return { processed: 0, sent: 0, rescheduled: 0, dead: 0 };
  }
  return processDmOutboxDrain({
    supabase,
    deliverFn: ({ discordId, payload }) => attemptDmDelivery({ discordId, payload, botToken }),
    // #2077: DM-død-alarm → ops-kanal m. @mention (var "general" via getDefaultWebhook).
    sendWebhookFn: sendOpsWebhook,
    getDefaultWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
    // #3130/#3483: en outbox-række der dør på en permanent modtager-fejl (403
    // eller 400/404) er samme døde kobling som direkte sendDM ser — tæl den med,
    // ellers når en bruger der kun rammes via outbox'en aldrig tærsklen.
    onPermanentRecipientFailure: recordDeadConnection,
    now,
  });
}

/**
 * Drain af webhook-outbox'en (#3545) — søster til drainDiscordDmOutbox ovenfor.
 *
 * deliverFn går direkte til attemptWebhookDelivery (IKKE sendWebhook): sendWebhook
 * ville lægge en fejlet levering i outbox'en igen og dermed lave en ny række for
 * hver drain-runde. serializeByUrl bevares, så drain-POSTs og live-POSTs mod
 * SAMME webhook aldrig rammer Discord som en samtidig byge (#2882).
 */
export async function drainDiscordWebhookOutbox({ now = new Date() } = {}) {
  // Live-guard: en ikke-prod-backend må heller ikke levere parkerede prod-
  // webhook-payloads (drain'en går udenom sendWebhook, direkte til delivery).
  if (liveDiscordBlocked("webhook-outbox-drain")) {
    return { processed: 0, sent: 0, rescheduled: 0, dead: 0 };
  }
  return processWebhookOutboxDrain({
    supabase,
    deliverFn: ({ webhookUrl, payload }) =>
      serializeByUrl(webhookUrl, () => attemptWebhookDelivery({ webhookUrl, payload })),
    // Dead-alarm → ops-kanal m. @mention (#2077). enqueueOnFailure:false, ellers
    // kan en fejlende alarm om outbox'en havne i outbox'en.
    sendWebhookFn: (url, payload) => sendOpsWebhook(url, payload, { enqueueOnFailure: false }),
    getAlarmWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
    now,
  });
}

/**
 * Aflever ét loebs-resultat-embed i den udgaaende notify-koe (#3624).
 *
 * Kaldes fra afviklingens notify-trin i stedet for sendWebhook, naar
 * race_notify_outbox_enabled er on. Returnerer `enqueued:false` naar koen ikke
 * tog imod — kalderen falder saa tilbage til synkron afsendelse, saa flaget ON
 * aldrig er daarligere end flaget OFF.
 *
 * Live-guarden gaelder her som ved sendWebhook: en ikke-prod-backend skal
 * hverken sende ELLER parkere prod-payloads. Den falder igennem til
 * sendWebhook, som selv no-op'er — dvs. praecis dagens adfaerd i staging.
 */
export async function enqueueRaceResultNotify({ raceId, messageType, webhookUrl, payload, now = new Date() }) {
  if (!webhookUrl) return { enqueued: false, duplicate: false, missingTable: false };
  if (liveDiscordBlocked("race-notify-enqueue")) {
    return { enqueued: false, duplicate: false, missingTable: false };
  }
  let safeWebhookUrl;
  try {
    safeWebhookUrl = assertDiscordWebhookUrl(webhookUrl);
  } catch {
    // best-effort: en ugyldig webhook-URL er ikke noget koen skal baere videre,
    // og en kø-aflevering maa aldrig kunne kaste ind i afviklingen. Kalderens
    // fallback rammer sendWebhook, som afviser URL'en igen og logger/capturer
    // den ÉT sted — en capture her ville give to events for samme fejl.
    return { enqueued: false, duplicate: false, missingTable: false };
  }
  return enqueueRaceNotify({
    supabase,
    raceId,
    messageType,
    webhookUrl: safeWebhookUrl,
    payload,
    captureExceptionFn: sentryCapture,
    now,
  });
}

/**
 * Afsender-tikket for notify-koen (#3624) — soester til drainDiscordWebhookOutbox.
 *
 * Samme to valg som dér, af samme grunde: deliverFn gaar direkte til
 * attemptWebhookDelivery (sendWebhook ville laegge en fejlet levering i #3545's
 * retry-koe OGSAA, og saa ville to koer proeve at levere samme besked), og
 * serializeByUrl bevares, saa drain-POSTs og live-POSTs mod SAMME webhook aldrig
 * rammer Discord som en samtidig byge (#2882).
 */
export async function drainRaceNotifyOutbox({ now = new Date() } = {}) {
  if (liveDiscordBlocked("race-notify-outbox-drain")) {
    return { processed: 0, sent: 0, rescheduled: 0, failed: 0, skipped: 0, purged: 0 };
  }
  return processRaceNotifyOutboxDrain({
    supabase,
    deliverFn: ({ webhookUrl, payload }) =>
      serializeByUrl(webhookUrl, () => attemptWebhookDelivery({ webhookUrl, payload })),
    sendWebhookFn: (url, payload) => sendOpsWebhook(url, payload, { enqueueOnFailure: false }),
    getAlarmWebhookFn: getOpsWebhook,
    captureExceptionFn: sentryCapture,
    now,
  });
}

/**
 * High-level wrapper: send a typed embed as DM to a team owner.
 * Honors users.discord_dm_enabled opt-out and never blocks the caller.
 *
 * #203: Routes via resolveDmTarget(teamId) — test-konti og staging-modes
 * skriver til stdout/test-channel i stedet for ægte DM, så smoke-tests
 * kan asserter DM uden at spamme rigtige managers.
 */
export async function notifyDiscordDM({ teamId = null, userId = null, type, title, description, fields = [], cronRun = false, client = supabase }) {
  // #4734: embedet bygges FOERST naar modtagerens sprog er kendt — `description`
  // og felt-navnene kan baere en locale-kode ({ code, params }), og en DM til en
  // manager med users.language = "da" skal rendres paa dansk. Test-routingen
  // nedenfor har ingen rigtig modtager og bruger derfor EN.
  const buildPayload = (language) => buildEmbed(type, title, description, fields, language);

  // #203: test-account / staging routing (teamId-scoped smoke-tests only).
  if (teamId) {
    const target = await resolveDmTarget(teamId);
    if (target === "stdout") {
      console.log("[discord-dm:stdout]", JSON.stringify({ teamId, type, title, payload: buildPayload(DEFAULT_LANGUAGE) }));
      return;
    }
    if (target === "test-channel") {
      const url = process.env.DISCORD_TEST_CHANNEL_WEBHOOK_URL;
      if (!url) {
        console.warn("[discord-dm:test-channel] DISCORD_TEST_CHANNEL_WEBHOOK_URL ikke sat — falder tilbage til stdout");
        console.log("[discord-dm:stdout]", JSON.stringify({ teamId, type, title, payload: buildPayload(DEFAULT_LANGUAGE) }));
        return;
      }
      await sendWebhook(url, buildPayload(DEFAULT_LANGUAGE));
      return;
    }
  }

  const recipient = await resolveDmRecipient({ teamId, userId, client });
  if (!recipient) {
    // #449: ikke en fejl (user kan have valgt opt-out eller mangler discord_id),
    // men log som info så vi kan se hvis ALLE DMs skippes pga. data-issue.
    console.info("[discord-dm:no-recipient]", { teamId, userId, type });
    // #2571: aggregeret rate-guard — no-op medmindre kalderen er en cron-tick
    // (cronRun:true). Se discordDmRateGuard.js for hvorfor/hvordan.
    // #8149: med slukket hovedafbryder tælles intet (se nedenfor), heller ikke her.
    if (cronRun && !(await playerDmEnabled())) return;
    recordDmAttempt({ type, skipped: true, cronRun });
    return;
  }
  // Per-type opt-out (default on when the pref is absent). Muted er et
  // bevidst spiller-valg, ikke et leverings-forsøg — tælles derfor slet ikke
  // i rate-guarden (hverken som skip eller delivered). Post-merge-review af
  // #2609 på #2571: talte den før HER (skipped:false) udvandede muted-brugere
  // no-recipient-skip-raten væk fra 100% i en blandet population.
  if (!isDmTypeEnabled(recipient.prefs, type)) {
    console.info("[discord-dm:muted]", { teamId, userId, type });
    return;
  }
  // #2571(b): tæl EFTER selve sendforsøget, ikke ved recipient-resolve — en
  // reel sendDM-fejl (udløbet token, bot fjernet, API-nedbrud) skal tælle som
  // skip, ikke fejlagtigt som "leveret".
  const delivered = await sendDM(recipient.discordId, buildPayload(recipient.language));
  // #8149: en slukket hovedafbryder er et bevidst valg ligesom muted, ikke et
  // fejlet leveringsforsøg. Tælles den, ville rate-guarden fyre en falsk
  // "alle DM'er skippet"-alarm efter tre cron-kørsler. Læsningen er husket.
  if (!delivered && cronRun && !(await playerDmEnabled())) return;
  recordDmAttempt({ type, skipped: !delivered, cronRun });
}

/**
 * Verify DM delivery to a specific Discord ID. Throws with a Danish message
 * suitable for displaying to the manager in ProfilePage.
 */
export async function sendTestDM(discordId, { language = DEFAULT_LANGUAGE } = {}) {
  // #8149: slukket = en venlig fejl i spillerens sprog i stedet for en besked.
  if (!(await playerDmEnabled())) {
    throw new Error(renderDmText({ code: "discord.dm.testPaused" }, language));
  }
  const botToken = getBotToken();
  if (!botToken) throw new Error("DISCORD_BOT_TOKEN/DISCORD_TOKEN er ikke sat på serveren");
  if (!discordId) throw new Error("Intet Discord-ID");
  let channelId;
  try {
    channelId = await openDmChannel(discordId, botToken);
  } catch (err) {
    throw new Error(`Kunne ikke åbne DM-kanal — del server med botten og slå "Allow DMs from server members" til (${err.message})`, { cause: err });
  }
  // #2520 gjorde DM-teksten EN (den er spillervendt, ikke ops). #4734: den
  // rendres nu i managerens eget sprog, som resten af DM-strømmen.
  await postDm(channelId, botToken, {
    embeds: [{
      title: `✅ ${renderDmText({ code: "discord.dm.testTitle" }, language)}`,
      description: renderDmText({ code: "discord.dm.testDescription" }, language),
      color: 0x2ecc71,
      footer: { text: "Cycling Zone" },
      timestamp: new Date().toISOString(),
    }],
  });
}

/**
 * Build a Discord embed message (kanal-broadcast — uden @mention)
 *
 * clampEmbedPayload er ikke pynt: rytter-, hold- og brugernavne interpoleres
 * direkte ind i title/description, og felt-værdier kommer fra kaldere der ikke
 * kender Discords grænser. Sprænges en grænse svarer Discord 400 (kode 50035),
 * og fejlen rammer ALLE modtagere af den notifikation på én gang — se
 * discordEmbedLimits.js for hvorfor det var en flok-afkoblings-risiko (#3483).
 */
function buildEmbed(type, title, description, fields = [], language = DEFAULT_LANGUAGE, now = new Date()) {
  return clampEmbedPayload({
    embeds: [{
      title: `${renderTypeLabel(type, language)}: ${renderDmText(title, language)}`,
      description: renderDmText(description, language),
      color: COLORS[type] || 0xe8c547,
      fields: renderDmFields(fields, language).map(f => ({ name: f.name, value: String(f.value), inline: f.inline ?? true })),
      footer: { text: "Cycling Zone" },
      timestamp: now.toISOString(),
    }],
  });
}

// Kun til test: buildEmbed er intern, men grænse-klipningen er sikkerhedskritisk
// (se #3483-review) og fortjener en direkte assertion frem for kun en indirekte.
export { buildEmbed as __buildEmbedForTests };

// ── Public notification functions ─────────────────────────────────────────────

export async function notifyNewAuction({ riderName, riderValue, sellerName, startPrice, endsAt, webhookUrl }) {
  const url = webhookUrl || await getDefaultWebhook();
  if (!url) return;
  const payload = buildEmbed(
    "auction_new",
    riderName,
    `**${sellerName}** put **${riderName}** up for auction!`,
    [
      { name: "Value", value: `${riderValue?.toLocaleString("en-US")} CZ$` },
      { name: "Starting bid", value: `${startPrice?.toLocaleString("en-US")} CZ$` },
      { name: "Ends", value: new Date(endsAt).toLocaleString("en-US") },
    ]
  );
  await sendWebhook(url, payload);
}

// Person-rettede notifications — DM-only (må ikke broadcastes til kanal)
export async function notifyOutbid({ riderName, newBid, bidderName, teamId, isAuto = false, exhausted = false }) {
  const fields = [
    { nameCode: "discord.field.newBid", value: `${newBid?.toLocaleString("en-US")} CZ$` },
    { nameCode: isAuto ? "discord.field.autoBidFrom" : "discord.field.bidBy", value: bidderName },
  ];
  const description = {
    code: exhausted
      ? "discord.dm.outbidExhausted"
      : isAuto
        ? "discord.dm.outbidAuto"
        : "discord.dm.outbid",
    params: { rider: `**${riderName}**` },
  };
  await notifyDiscordDM({
    teamId,
    type: "auction_outbid",
    title: riderName,
    description,
    fields,
  });
}

// #2571: notifyAuctionWon har TO kaldere — cron.js' 60s-finalizer-tick (cron-drevet)
// og POST /api/auctions/:id/finalize (admin-request-scopet). cronRun default false
// (ikke sat), så kun cron.js' eksplicitte cronRun:true fodrer rate-guarden — den
// manuelle admin-finalize skal ikke kunne forurene et cron-run-streak.
export async function notifyAuctionWon({ riderName, finalPrice, teamId, cronRun = false }) {
  const fields = [{ nameCode: "discord.field.finalPrice", value: `${finalPrice?.toLocaleString("en-US")} CZ$` }];
  await notifyDiscordDM({
    teamId,
    type: "auction_won",
    title: riderName,
    // #4734: Discord-markdown (**) foelger med parameteren, ikke locale-strengen,
    // saa en oversaetter ikke kan tabe eller flytte formateringen.
    description: { code: "discord.dm.auctionWon", params: { rider: `**${riderName}**` } },
    fields,
    cronRun,
  });
}

export async function notifyTransferOffer({ riderName, offerAmount, buyerName, teamId }) {
  const fields = [{ nameCode: "discord.field.offer", value: `${offerAmount?.toLocaleString("en-US")} CZ$` }];
  const description = {
    code: "discord.dm.transferOffer",
    params: { buyer: `**${buyerName}**`, rider: `**${riderName}**` },
  };
  await notifyDiscordDM({
    teamId,
    type: "transfer_offer",
    title: riderName,
    description,
    fields,
  });
}

export async function notifyTransferResponse({ riderName, accepted, teamId, counterAmount }) {
  const type = accepted ? "transfer_accepted" : "transfer_rejected";
  const fields = [];
  if (counterAmount) fields.push({ nameCode: "discord.field.counterOffer", value: `${counterAmount?.toLocaleString("en-US")} CZ$` });
  const description = {
    code: accepted
      ? "discord.dm.transferAccepted"
      : counterAmount
        ? "discord.dm.transferCountered"
        : "discord.dm.transferRejected",
    params: { rider: `**${riderName}**` },
  };
  await notifyDiscordDM({ teamId, type, title: riderName, description, fields });
}

// Watchlist: en rytter på din ønskeliste er sat på auktion. DM'es på userId
// (watcherens user_id er i hånden, ikke et teamId). Ny DM-strøm — styret af
// `watchlist_rider_auction`-toggle i profilindstillingerne.
export async function notifyWatchlistRiderAuction({ userId, riderName, endsAt }) {
  const fields = [];
  if (endsAt) fields.push({ nameCode: "discord.field.ends", value: new Date(endsAt).toLocaleString("en-US") });
  await notifyDiscordDM({
    userId,
    type: "watchlist_rider_auction",
    title: riderName,
    description: { code: "discord.dm.watchlistRiderAuction", params: { rider: `**${riderName}**` } },
    fields,
  });
}

// Bestyrelses-reaktion, DM til hold-ejeren. type = board_update | board_critical
// — begge styret af `board_update`-toggle. Ny DM-strøm.
//
// #2569: board-cronsene har userId i hånden (ikke teamId), præcis som
// notifyWatchlistRiderAuction. Signaturen tog KUN teamId, så cron.js'
// `notifyBoardUpdateDM({ userId })` blev droppet tavst → teamId=undefined og
// userId=null nåede resolveDmRecipient, som intet havde at slå op på. Resultat:
// hver eneste bestyrelses-DM siden #2157 (4/7) endte i [discord-dm:no-recipient]
// uden Sentry-capture. Begge nøgler føres nu igennem — resolveDmRecipient
// foretrækker userId og falder tilbage til teamId-opslaget.
export async function notifyBoardUpdateDM({
  teamId = null,
  userId = null,
  type = "board_update",
  title,
  description,
  fields = [],
  notifyFn = notifyDiscordDM,
  // #2571: eneste kalder i produktion er cron.js (board auto-accept + mid-season
  // review) — default cronRun:true afspejler det, så rate-guarden ser strømmen
  // uden at hvert call-site skal huske at sætte flaget.
  cronRun = true,
}) {
  await notifyFn({ teamId, userId, type, title, description, fields, cronRun });
}

// #3400: race/stage-result digest DM — mirrors race_result/stage_result notif
// content (narrative headline + personal result, see discordRaceDigestSweep.js)
// to Discord for managers with discord_id + discord_dm_enabled. Digest, not
// per-event: the sweep collapses an entire Copenhagen calendar day's results
// into ONE call here (max 1 DM/manager/day, enforced by discordRaceDigestSweep.js's
// discord_race_digest_log dedupe — mirrors emailRaceDigestSweep.js's email_log
// pattern). cronRun default true (only caller today is the daily cron sweep).
//
// NOTE: the injectable delivery param is named `deliverDM`, NOT `notifyFn` —
// financeNotificationContract.test.js's discovery regex treats any
// `notifyFn({ type: "<literal>" })` call as an in-app notifications.type that
// must exist in notifications_type_check (database/schema.sql). "race_result_digest"
// is a Discord-EMBED type (COLORS above + discord.typeLabel.* in the locale
// files, see discordDmCopy.js), never inserted into the
// notifications table, so it must not be discoverable by that guard.
export async function notifyRaceResultDigestDM({
  teamId = null,
  userId = null,
  title,
  description,
  fields = [],
  deliverDM = notifyDiscordDM,
  cronRun = true,
}) {
  await deliverDM({ teamId, userId, type: "race_result_digest", title, description, fields, cronRun });
}

export async function notifyTransferCompleted({ riderName, sellerName, buyerName, price }) {
  const url = await getWebhookByType("transfer_history");
  if (!url) return;
  const payload = buildEmbed(
    "transfer_completed",
    riderName,
    `**${riderName}** has moved from **${sellerName}** to **${buyerName}**`,
    [{ name: "Price", value: `${price?.toLocaleString("en-US")} CZ$` }]
  );
  await sendWebhook(url, payload);
}

export async function notifySwapCompleted({ offeredName, requestedName, proposingName, receivingName, cash }) {
  const url = await getWebhookByType("transfer_history");
  if (!url) return;
  const fields = [];
  if (cash) fields.push({ name: "Cash adjustment", value: `${cash?.toLocaleString("en-US")} CZ$` });
  const payload = buildEmbed(
    "swap_completed",
    `${offeredName} ↔ ${requestedName}`,
    `**${proposingName}** and **${receivingName}** have completed a swap`,
    fields
  );
  await sendWebhook(url, payload);
}

export async function sendTestEmbed(webhookUrl) {
  const payload = buildEmbed(
    "season_started",
    "Test webhook",
    "Cycling Zone webhook is working correctly!",
    [{ name: "Time", value: new Date().toLocaleString("en-US") }]
  );
  try {
    const safeWebhookUrl = assertDiscordWebhookUrl(webhookUrl);
    const res = await fetch(safeWebhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text();
      return { ok: false, status: res.status, error: text.slice(0, 200) };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, status: 0, error: err.message };
  }
}

// ── In-game feedback mirror (#2602) ───────────────────────────────────────────
// Player-submitted feedback/bug reports (POST /api/feedback) are mirrored to a
// private owner-facing channel so they don't require a separate admin UI to
// notice. Guarded by DISCORD_FEEDBACK_WEBHOOK_URL — silent no-op (no fallback
// to the default/general webhook) when unset, since this is unmoderated
// free-text from players and must not leak into a public channel by accident.
const FEEDBACK_CATEGORY_LABELS = {
  feedback: "💬 Feedback",
  bug: "🐛 Bug report",
  idea: "💡 Idea",
  // #5284: fairplay-rapporter delte tidligere "fairplay" som rå kategorinavn
  // (samme fallback som en helt ukendt kategori ville få) — usynligt i en
  // kanal fuld af feedback/bug/idea-embeds.
  fairplay: "🚩 Fair play report",
};

function tradeRiderName(rider) {
  if (!rider) return null;
  return [rider.firstname, rider.lastname].filter(Boolean).join(" ") || null;
}

// Bygger de ekstra Discord-felter for en fairplay-rapport HVOR handlen kunne
// opløses (trade != null) — rytter, A → B, pris og ratio. Ingen af felterne
// tilføjes for andre kategorier eller når trade er null (manglende/slettet
// handel, eller en kontaktformular-fairplay-rapport uden metadata) — samme
// fritekst-only-visning som før #5284 i så fald.
function buildTradeFields(trade) {
  if (!trade) return [];
  const fields = [];

  const riderName = trade.rider
    ? tradeRiderName(trade.rider)
    : trade.riders
      ? [tradeRiderName(trade.riders.offered) || "?", tradeRiderName(trade.riders.requested) || "?"].join(" ↔ ")
      : null;
  if (riderName) fields.push({ name: "Rider", value: riderName });

  if (trade.team_a?.name && trade.team_b?.name) {
    fields.push({ name: "Teams", value: `${trade.team_a.name} → ${trade.team_b.name}` });
  }

  if (typeof trade.price === "number") {
    fields.push({ name: trade.type === "swap" ? "Cash adjustment" : "Price", value: trade.price.toLocaleString("en-US") });
  }

  if (trade.market_value_ratio != null) {
    fields.push({ name: "Ratio vs. market value", value: `${Math.round(trade.market_value_ratio * 100)}%` });
  }

  return fields;
}

export async function notifyPlayerFeedback({ category, message, pagePath, teamName, trade = null, sendWebhookFn = sendWebhook }) {
  const url = (process.env.DISCORD_FEEDBACK_WEBHOOK_URL || "").trim();
  if (!url) return;
  const fields = [];
  if (teamName) fields.push({ name: "Team", value: teamName });
  if (pagePath) fields.push({ name: "Page", value: pagePath });
  // Trade-felter er fairplay-only og kommer FØR footer men EFTER team/page —
  // andre kategorier sender aldrig `trade`, så adfærden for dem er uændret.
  if (category === "fairplay") fields.push(...buildTradeFields(trade));
  const payload = {
    embeds: [{
      title: FEEDBACK_CATEGORY_LABELS[category] || category,
      description: message.length > 1800 ? `${message.slice(0, 1800)}…` : message,
      color: category === "bug" ? 0xe74c3c : category === "idea" ? 0xe8c547 : category === "fairplay" ? 0xe67e22 : 0x3498db,
      fields,
      footer: { text: "Cycling Zone · in-game feedback" },
      timestamp: new Date().toISOString(),
    }],
  };
  await sendWebhookFn(url, payload);
}

// ── Forum-aktivitet til ejeren (#3201) ────────────────────────────────────────
// Ejer-direktiv 3/8: "mere tydeligt for mig, som admin, når der kommer nye
// beskeder". Nye opslag/svar/rapporter pinges til DISCORD_FORUM_WEBHOOK_URL;
// falder tilbage til ops-webhooken (privat kanal m. @mention) så pinget virker
// uden ny provisionering. INGEN fallback til default/general-webhooken ud over
// hvad getOpsWebhook selv gør — forum-indhold er spiller-synligt i forvejen,
// men pings hører hjemme hos ejeren, ikke i en spiller-kanal.
const FORUM_KIND_META = {
  post: { label: "🗣️ New forum post", color: 0x3498db },
  reply: { label: "💬 New forum reply", color: 0x2ecc71 },
  report: { label: "🚩 Forum report", color: 0xe74c3c },
};

// #4492: SKAL matche FORUM_CATEGORIES i backend/lib/forum.js — udvid begge
// sammen. Kun labels til Discord-pinget; ingen valideringsrolle her.
const FORUM_CATEGORY_LABELS = {
  roadmap: "Roadmap",
  general: "General",
  feedback_ideas: "Feedback & ideas",
  questions: "Questions & answers",
  tactics: "Tactics & strategy",
  transfers: "Transfers",
  off_topic: "Off-topic",
};

export async function notifyForumActivity({
  kind,
  title,
  body,
  category,
  username,
  teamName,
  sendWebhookFn = sendWebhook,
}) {
  const meta = FORUM_KIND_META[kind] || FORUM_KIND_META.post;
  const dedicated = (process.env.DISCORD_FORUM_WEBHOOK_URL || "").trim();
  // #9031: uden dedikeret forum-webhook sendes forumindlæg ikke længere til ops-kanalen (det pingede ejeren).
  const url = dedicated || null;
  if (!url) return;

  const fields = [];
  if (username) fields.push({ name: "By", value: teamName ? `${username} (${teamName})` : username, inline: true });
  if (category) fields.push({ name: "Category", value: FORUM_CATEGORY_LABELS[category] || "General", inline: true });

  const payload = {
    embeds: [{
      title: title ? `${meta.label}: ${title.slice(0, 200)}` : meta.label,
      description: body ? (body.length > 1000 ? `${body.slice(0, 1000)}…` : body) : "",
      color: meta.color,
      fields,
      footer: { text: "Cycling Zone · forum" },
      timestamp: new Date().toISOString(),
    }],
  };
  await sendWebhookFn(url, payload);
}

export async function notifySeasonEvent({ type, seasonNumber, webhookUrl, cutover = /** @type {{supabase: typeof supabase, fromSeasonId: string, at: string}|null} */ (null) }) {
  const url = webhookUrl || await getDefaultWebhook();
  if (!url) return;
  const payload = buildEmbed(
    type,
    `Season ${seasonNumber}`,
    type === "season_started"
      ? `Season ${seasonNumber} has now started! Good luck to all managers. 🚴`
      : `Season ${seasonNumber} has ended! Results and promotion/relegation have been processed.`
  );
  if (cutover) {
    const { error } = await cutover.supabase.rpc("enqueue_cutover_discord", {
      p_from: cutover.fromSeasonId, p_event: type, p_webhook: url, p_payload: payload, p_now: cutover.at,
    });
    if (error) throw new Error(error.message);
    return { queued: true };
  }
  await sendWebhook(url, payload);
}
