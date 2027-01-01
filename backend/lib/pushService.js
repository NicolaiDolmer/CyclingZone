// #6590 · Push-notifikationer: politik + udsendelse (spor 2 af #6584).
//
// Design (ejer-go 13/10, uden aendringer):
//   docs/superpowers/specs/2026-10-13-6584-push-og-twa-design.md §1-§5
//
// Push er en ny KANAL for de notifikationer der allerede skrives
// (notifyUser → notifications). De ~50 kaldsteder roeres ikke: en sweep hvert
// minut laeser nye raekker siden en cursor (samme moenster som
// raceNotifyOutbox.js) og afgoer pr. raekke:
//
//   type → kategori → spillerens valg → stille timer → doegnloft → send / koe
//
// Reglerne (ejer-godkendte, issue #6590):
//   - 5 kategorier, spilleren slaar selv til/fra. Standard efter opt-in:
//     auktioner, loeb, transfers og frister til; akademi fra.
//   - Auktioner: overbudt KUN naar auktionen slutter inden for et kort vindue
//     ("sidste minut"); vundet altid.
//   - Loeb og akademi sendes aldrig enkeltvis, kun som resumé (digest).
//   - Loft: hoejst PUSH_DAILY_CAP push pr. spiller pr. doegn (spillerens
//     kalenderdoegn). Resten venter til naeste resumé.
//   - Frister (#8784, ejer 5/12 + 7/12): én push pr. frist-TYPE, der opdaterer
//     sig selv. Samme tag pr. type ("deadline-<type>"), og teksten samler dagens
//     ulaeste advarsler af typen ("3 contracts expiring"). En ny advarsel inden
//     for DEADLINE_REALERT_MS erstatter pushen lydloest (renotify=false) og
//     taeller ikke i loftet; senere vibrerer den igen. En anden type (fx
//     udtagelse) har sit eget tag og sin egen push. Indbakken er uaendret.
//   - Auktionsbeskeder (#8784, ejer 5/12): rytterens navn foerst, et tryk aabner
//     auktionen, og er spilleren overbudt, er der to knapper ("Byd igen" og
//     "Åbn auktion"). "Byd igen" aabner kun budfeltet; der bydes altid i spillet.
//   - Tallet paa app-ikonet er det der staar under "Skal handles", ikke ulaeste.
//   - Stille timer 22-08 i spillerens tidszone (users.timezone, IANA, NULL =
//     Europe/Copenhagen). Ingen undtagelser, heller ikke "sidste minut".
//     Til som standard; spilleren kan slaa dem fra (push_prefs.quietHours =
//     false, #9238, ejer 5/12 + 7/12).
//   - #9238: tre nye kategorier (oenskeliste-auktion, bestyrelsen, transfersvar
//     under transfers), som foer kun kom paa Discord. Ingen faar noget taendt i
//     stilhed: spillere, der havde push foer #9238 (push_prefs.v < 2), starter
//     med de nye kategorier slukket; nye abonnenter faar standarden.
//   - Samme tag pr. kategori (frister: pr. type) og samme Topic (RFC 8030), saa
//     en ny besked erstatter den gamle i stedet for at stable sig.
//
// Teksten genbruger notifikationens egne i18n-noegler
// (metadata.titleCode/messageCode) paa spillerens users.language. Raekker uden
// noegler (aeldre kaldsteder) sendes med deres gemte title/message, praecis som
// indbakken viser dem. De eneste nye tekster er resumé-overskriften og
// kategori-taellerne (backendMessages.json, push.digest.*).
//
// Slukket flag (app_config.push_enabled = off, startstadiet) = sweepen laeser
// intet andet og sender intet. Manglende VAPID-noegler = samme.

import { readFlagStage, evaluateFlagStage } from "./featureStage.js";
import { SEASON_DIGEST_FLAG_KEY, SEASON_DIGEST_PUSH_TYPES, boardMeetingText, missingSquadText } from "./seasonDigestText.js"; // #9514
import { normalizeLanguage, translate } from "./i18nServer.js";
import { getPendingInboxItems } from "./inboxPending.js";
import { captureException } from "./sentry.js";
import { fetchAllRowsChunkedIn } from "./supabasePagination.js";
import { readAllIn } from "./readAll.ts";
import { readVapidConfig, sendWebPush, isValidPushEndpoint } from "./webPush.ts";

export const PUSH_FLAG_KEY = "push_enabled";
export const PUSH_CURSOR_KEY = "push_sweep_cursor";

export const PUSH_DAILY_CAP = 6;
// #9238: push_prefs.v. Spillere uden v (eller v < 2) havde push foer de nye
// kategorier kom, og faar dem slukket (`legacyDefault`). Saettes ved foerste
// abonnement (routes/pushRoutes.ts).
export const PUSH_PREFS_VERSION = 2;
export const QUIET_START_MINUTE = 22 * 60;
export const QUIET_END_MINUTE = 8 * 60;
export const DEFAULT_TIMEZONE = "Europe/Copenhagen";
// "Sidste minut" for overbudt-push. Produkt-konstant (spec §2): kan justeres
// uden migration. Et bud senere end dette foer slut giver push; tidligere bud
// bliver i indbakken.
export const AUCTION_LAST_MINUTE_WINDOW_MS = 30 * 60 * 1000;
// Loebs-resuméet sendes "efter dagens sidste etape". Der findes ikke ét signal
// for "dagens etaper er kørt", saa resuméet sendes naar der ikke er kommet et
// nyt loebsresultat til spilleren i dette tidsrum.
export const RACE_DIGEST_SETTLE_MS = 90 * 60 * 1000;
// Sweepen kigger aldrig laengere tilbage end dette. Har flaget vaeret slukket i
// en uge, maa et taend ikke sende ugens gamle notifikationer.
export const SWEEP_MAX_LOOKBACK_MS = 15 * 60 * 1000;
export const DELIVERY_RETENTION_DAYS = 30;
// Frister: en ny advarsel af samme type vibrerer tidligst igen efter dette
// (ejer 5/12, #8784). Inden da erstattes pushen lydloest.
export const DEADLINE_REALERT_MS = 10 * 60 * 1000;
// Lydloese opdateringer bogfoeres under denne kategori, saa de ikke taeller i loftet.
export const DEADLINE_UPDATE_CATEGORY = "deadlines_update";
// Hoejst saa mange af dagens advarsler samles i én frist-push.
const DEADLINE_AGGREGATE_CAP = 50;
const DEADLINE_NAMES_SHOWN = 3;
const SWEEP_BATCH = 500;
const QUEUE_BATCH = 1000; // = PostgREST-loftet; resten tages i naeste tick
// Et resumé taeller hoejst saa mange notifikationer pr. spiller (PostgREST-loftet er 1000).
const DIGEST_LOOKUP_CAP = 500;
const MAX_SUBSCRIPTION_FAILURES = 10;

export const PUSH_CATEGORIES = Object.freeze([
  {
    key: "auctions",
    types: ["auction_outbid", "auction_proxy_outbid", "auction_won"],
    mode: "instant",
    defaultOn: true,
    url: "/auctions",
    urgency: "high",
    ttlSeconds: AUCTION_LAST_MINUTE_WINDOW_MS / 1000,
  },
  { key: "races", types: ["stage_result", "race_result"], mode: "digest", defaultOn: true, url: "/notifications" },
  {
    key: "watchlist",
    types: ["watchlist_rider_auction"],
    mode: "instant",
    defaultOn: true,
    legacyDefault: false,
    url: "/auctions",
  },
  {
    key: "transfers",
    // #9238: svar paa dine bud (accepteret/afvist) foelger transfer-valget.
    types: ["transfer_offer_received", "transfer_counter", "transfer_offer_accepted", "transfer_offer_rejected"],
    mode: "instant",
    defaultOn: true,
    url: "/transfers",
  },
  {
    key: "deadlines",
    types: ["selection_warning", "squad_below_minimum", "deadline_day_warning", "contract_expiring"],
    mode: "instant",
    defaultOn: true,
    url: "/notifications",
  },
  {
    key: "academy",
    types: ["academy_intake_ready", "academy_graduation_ready", "scout_report_ready"],
    mode: "digest",
    defaultOn: false,
    url: "/notifications",
  },
  { key: "board", types: ["board_update", "board_critical"], mode: "instant", defaultOn: false, url: "/board" },
]);

export const PUSH_CATEGORY_KEYS = Object.freeze(PUSH_CATEGORIES.map((c) => c.key));
const CATEGORY_BY_KEY = new Map(PUSH_CATEGORIES.map((c) => [c.key, c]));
const CATEGORY_BY_TYPE = new Map(PUSH_CATEGORIES.flatMap((c) => c.types.map((t) => [t, c])));
export const PUSH_NOTIFICATION_TYPES = Object.freeze(PUSH_CATEGORIES.flatMap((c) => c.types));
const OUTBID_TYPES = new Set(["auction_outbid", "auction_proxy_outbid"]);
// Begge typer bruges ogsaa, naar autobuddet HOLDT foeringen eller blev stoppet.
// Kun disse titler betyder, at spilleren er overbudt (#8784).
const OUTBID_TITLE_CODES = new Set(["notif.transfer.auctionOutbid.title", "notif.autoBidExhausted.title"]);
// Kategorier hvor beskeden handler om én auktion (related_id = auktionens id).
const AUCTION_PUSH_CATEGORIES = new Set(["auctions", "watchlist"]);
// Typer hvis auktion slaas op ved afsendelse (tid tilbage, "sidste minut").
const AUCTION_LOOKUP_TYPES = new Set([...OUTBID_TYPES, "watchlist_rider_auction"]);
// Frist-kategorien: én selvopdaterende push pr. type (#8784).
export const DEADLINE_CATEGORY = "deadlines";
const DIGEST_TAG = "digest";

/** Tag og RFC 8030-Topic for én frist-type (hoejst 32 tegn, [A-Za-z0-9_-]). */
export function deadlineTag(type) {
  return `deadline-${type}`.slice(0, 32);
}

export function categoryForType(type) {
  return CATEGORY_BY_TYPE.get(type) ?? null;
}

// ── Praeferencer ─────────────────────────────────────────────────────────────

function isLegacyPrefs(pushPrefs) {
  const v = pushPrefs && typeof pushPrefs === "object" ? pushPrefs.v : undefined;
  return !(typeof v === "number" && v >= PUSH_PREFS_VERSION);
}

/** users.push_prefs → { auctions: true, ... } med standarder for manglende noegler. */
export function resolveCategoryPrefs(pushPrefs) {
  const stored = pushPrefs && typeof pushPrefs === "object" ? pushPrefs.categories : null;
  const legacy = isLegacyPrefs(pushPrefs);
  const out = {};
  for (const category of PUSH_CATEGORIES) {
    const value = stored && typeof stored === "object" ? stored[category.key] : undefined;
    const fallback = legacy && typeof category.legacyDefault === "boolean" ? category.legacyDefault : category.defaultOn;
    out[category.key] = typeof value === "boolean" ? value : fallback;
  }
  return out;
}

/** Stille timer er til, medmindre spilleren har slaaet dem fra (#9238). */
export function resolveQuietHours(pushPrefs) {
  return !(pushPrefs && typeof pushPrefs === "object" && pushPrefs.quietHours === false);
}

/** API-graense: kun kendte kategorier med rigtige booleans. */
export function sanitizeCategoryPatch(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { categories: {}, unknownKeys: [], invalid: input != null };
  const categories = {};
  const unknownKeys = [];
  let invalid = false;
  for (const [key, value] of Object.entries(input)) {
    if (!CATEGORY_BY_KEY.has(key)) unknownKeys.push(key);
    else if (typeof value !== "boolean") invalid = true;
    else categories[key] = value;
  }
  return { categories, unknownKeys, invalid };
}

// ── Tid og tidszoner ─────────────────────────────────────────────────────────

const formatterCache = new Map();
function zonedFormatter(timeZone) {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Gyldig IANA-zone eller DEFAULT_TIMEZONE. Ugyldige vaerdier kaster aldrig. */
export function normalizeTimeZone(timeZone) {
  if (typeof timeZone !== "string" || !timeZone.trim() || timeZone.length > 64) return DEFAULT_TIMEZONE;
  try {
    zonedFormatter(timeZone.trim());
    return timeZone.trim();
  } catch {
    // best-effort: en ugyldig zone (fx en gammel browser-streng) falder tilbage til standarden.
    return DEFAULT_TIMEZONE;
  }
}

export function isValidTimeZone(timeZone) {
  return typeof timeZone === "string" && normalizeTimeZone(timeZone) === timeZone.trim() && timeZone.trim() !== "";
}

/** Vaegur-dele i zonen: { year, month, day, hour, minute, second }. */
export function zonedParts(date, timeZone) {
  const parts = {};
  for (const p of zonedFormatter(normalizeTimeZone(timeZone)).formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return parts;
}

/** Zonens forskydning fra UTC i ms paa et givet tidspunkt. */
function zoneOffsetMs(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Lokal vaeg-tid i zonen → UTC-tidspunkt (to gennemloeb daekker sommertid). */
export function zonedTimeToUtc({ year, month, day, hour = 0, minute = 0 }, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  let utc = guess - zoneOffsetMs(new Date(guess), timeZone);
  utc = guess - zoneOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

export function localMinuteOfDay(now, timeZone) {
  const p = zonedParts(now, timeZone);
  return p.hour * 60 + p.minute;
}

export function isQuietHours(now, timeZone) {
  const minute = localMinuteOfDay(now, timeZone);
  return minute >= QUIET_START_MINUTE || minute < QUIET_END_MINUTE;
}

function shiftDay({ year, month, day }, delta) {
  const d = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** Seneste gang stille timer sluttede (kl. 08 lokal tid), som UTC-tidspunkt. */
export function lastQuietEnd(now, timeZone) {
  const p = zonedParts(now, timeZone);
  const today = { year: p.year, month: p.month, day: p.day };
  const endHour = Math.floor(QUIET_END_MINUTE / 60);
  const endMinute = QUIET_END_MINUTE % 60;
  const day = p.hour * 60 + p.minute >= QUIET_END_MINUTE ? today : shiftDay(today, -1);
  return zonedTimeToUtc({ ...day, hour: endHour, minute: endMinute }, timeZone);
}

/** Lokal midnat i dag (loftets doegn), som UTC-tidspunkt. */
export function startOfLocalDay(now, timeZone) {
  const p = zonedParts(now, timeZone);
  return zonedTimeToUtc({ year: p.year, month: p.month, day: p.day, hour: 0, minute: 0 }, timeZone);
}

// ── Beslutninger (rene, testede) ─────────────────────────────────────────────

/** Overbudt taeller kun som "sidste minut" hvis auktionen slutter inden for vinduet. */
export function isLastMinuteOutbid(notification, auction) {
  if (!auction) return false;
  const end = Date.parse(auction.calculated_end ?? "");
  const at = Date.parse(notification.created_at ?? "");
  if (!Number.isFinite(end) || !Number.isFinite(at)) return false;
  const remaining = end - at;
  return remaining >= 0 && remaining <= AUCTION_LAST_MINUTE_WINDOW_MS;
}

/**
 * Afgoer hvad der skal ske med én spillers nye notifikationer i dette tick.
 *
 * @param {object} p
 * @param {Array<object>} p.notifications  nye raekker (sorteret aeldst foerst)
 * @param {object} p.prefs                 resolveCategoryPrefs(...)
 * @param {string} p.timeZone
 * @param {number} p.sentToday             push sendt i spillerens kalenderdoegn
 * @param {Date} p.now
 * @param {Map<string, object>} [p.auctions]  auktion pr. id (til "sidste minut")
 * @param {boolean} [p.quietHours]           stille timer til (standard) eller slaaet fra (#9238)
 * @param {Map<string, number>} [p.deadlineLastAlertAt]  frist-type → seneste vibrerende push (ms)
 * @returns {{ send: Array<{category: object, notifications: object[], deadlineType?: string, renotify: boolean}>,
 *             queue: Array<{notification: object, category: object, reason: string}>,
 *             skipped: number }}
 */
export function planUserNotifications({
  notifications,
  prefs,
  timeZone,
  sentToday,
  now,
  auctions = new Map(),
  deadlineLastAlertAt = new Map(),
  quietHours = true,
}) {
  const send = [];
  const queue = [];
  let skipped = 0;
  const instantByCategory = new Map();
  for (const notification of notifications) {
    const category = categoryForType(notification.type);
    if (!category || prefs[category.key] !== true) {
      skipped += 1;
      continue;
    }
    if (OUTBID_TYPES.has(notification.type) && !isLastMinuteOutbid(notification, auctions.get(notification.related_id))) {
      skipped += 1; // bliver i indbakken; ikke en grund til at ringe
      continue;
    }
    if (category.mode === "digest") {
      queue.push({ notification, category, reason: "digest" });
      continue;
    }
    // Frister grupperes pr. type: hver type er sin egen push (eget tag).
    const groupKey = category.key === DEADLINE_CATEGORY ? `${category.key}:${notification.type}` : category.key;
    if (!instantByCategory.has(groupKey)) instantByCategory.set(groupKey, []);
    instantByCategory.get(groupKey).push(notification);
  }

  const quiet = quietHours && isQuietHours(now, timeZone);
  let budget = PUSH_DAILY_CAP - sentToday;
  for (const category of PUSH_CATEGORIES) {
    const groups = [...instantByCategory.entries()].filter(([key]) => key === category.key || key.startsWith(`${category.key}:`));
    for (const [groupKey, items] of groups) {
      const deadlineType = category.key === DEADLINE_CATEGORY ? groupKey.slice(category.key.length + 1) : undefined;
      const lastAlert = deadlineType ? deadlineLastAlertAt.get(deadlineType) : undefined;
      const silentUpdate = lastAlert != null && now.getTime() - lastAlert < DEADLINE_REALERT_MS;
      if (quiet) {
        for (const notification of items) queue.push({ notification, category, reason: "quiet" });
      } else if (silentUpdate) {
        // Samme frist ringede for under 10 min siden: opdater teksten uden lyd. Taeller ikke i loftet.
        send.push({ category, notifications: items, deadlineType, renotify: false });
      } else if (budget <= 0) {
        for (const notification of items) queue.push({ notification, category, reason: "cap" });
      } else {
        // Flere i samme kategori (frister: samme type) i samme tick = ét push, samme tag.
        send.push({ category, notifications: items, ...(deadlineType ? { deadlineType } : {}), renotify: true });
        budget -= 1;
      }
    }
  }
  return { send, queue, skipped };
}

/**
 * Skal spillerens koe sendes som resumé nu?
 *  - aldrig i stille timer, aldrig over loftet
 *  - alt der blev lagt i koe FOER stille timer sluttede sidst (morgen-resuméet):
 *    stille-timer-raekker, loft-raekker og akademi
 *  - loebs-resuméet: naar der ikke er kommet nyt loebsresultat i RACE_DIGEST_SETTLE_MS
 */
export function isDigestDue({ rows, now, timeZone, sentToday, quietHours = true }) {
  if (!rows.length) return false;
  if (quietHours && isQuietHours(now, timeZone)) return false;
  if (sentToday >= PUSH_DAILY_CAP) return false;
  const quietEnd = lastQuietEnd(now, timeZone).getTime();
  const isRaceDigest = (r) => r.reason === "digest" && r.category === "races";
  if (rows.some((r) => !isRaceDigest(r) && Date.parse(r.queued_at) < quietEnd)) return true;
  const raceTimes = rows.filter(isRaceDigest).map((r) => Date.parse(r.queued_at)).filter(Number.isFinite);
  if (raceTimes.length && now.getTime() - Math.max(...raceTimes) >= RACE_DIGEST_SETTLE_MS) return true;
  return false;
}

// ── Tekst ────────────────────────────────────────────────────────────────────

function renderNotificationText(notification, language) {
  const meta = notification.metadata && typeof notification.metadata === "object" ? notification.metadata : {};
  const title = meta.titleCode
    ? translate(meta.titleCode, meta.titleParams ?? {}, { language, fallback: notification.title ?? "" })
    : notification.title ?? "";
  const body = meta.messageCode
    ? translate(meta.messageCode, meta.messageParams ?? {}, { language, fallback: notification.message ?? "" })
    : notification.message ?? "";
  return { title: String(title).slice(0, 120), body: String(body).slice(0, 300) };
}

function messageParams(notification) {
  const params = notification.metadata && typeof notification.metadata === "object" ? notification.metadata.messageParams : null;
  return params && typeof params === "object" ? params : {};
}

/**
 * Dybt link til én auktion. `bid` aabner budfeltet (knappen "Byd igen"); linket
 * byder aldrig selv. Siden viser en afsluttet auktion uden budfelt.
 */
export function auctionUrl(auctionId, { bid = false } = {}) {
  return `/auctions?auction=${encodeURIComponent(auctionId)}${bid ? "&bid=1" : ""}`;
}

/**
 * "4 minutter" / "40 sekunder" / "5 timer" / "3 dage" paa spillerens sprog, eller null
 * naar tiden er gaaet (eller ukendt). #9580: enheden skrives helt ud, aldrig "min." eller
 * "sek." (ingen forkortelser i spillet). Timer op til 48, derefter dage.
 */
export function formatTimeLeft(endIso, now, language) {
  const ms = Date.parse(endIso ?? "") - now.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const minutes = Math.floor(ms / 60000);
  const hours = Math.floor(minutes / 60);
  const [value, unit] = hours >= 48 ? [Math.floor(hours / 24), "day"]
    : hours >= 1 ? [hours, "hour"]
    : minutes >= 1 ? [minutes, "minute"]
    : [Math.ceil(ms / 1000), "second"];
  return new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "long" }).format(value);
}

/**
 * Auktionsbesked (#8784, ejer 5/12): rytterens navn staar altid foerst, og et
 * tryk aabner netop den auktion. Kun naar spilleren faktisk ER overbudt, faar
 * beskeden "du er overbudt" og de to knapper; et autobud der holdt foeringen
 * eller en vundet auktion beholder sin egen titel efter navnet.
 */
// Auktioner man stadig kan byde paa (samme to statusser som resten af backend).
const OPEN_AUCTION_STATUSES = new Set(["active", "extended"]);

/**
 * Kan spilleren byde igen lige nu? Kontrol 18/12: sluttidspunktet alene er ikke nok.
 * En annulleret eller afsluttet auktion har intet at byde paa, og foerer spilleren
 * igen (et senere bud eller autobud), er der intet at gentage. Kendes holdet ikke,
 * vises knappen ikke.
 */
export function canBidAgain(auction, viewerTeamId) {
  if (!auction || !OPEN_AUCTION_STATUSES.has(auction.status)) return false;
  if (!viewerTeamId) return false;
  // Genkontrol 18/12: overbudt kræver en aktuel budgiver, der ikke er spilleren selv.
  return Boolean(auction.current_bidder_id) && auction.current_bidder_id !== viewerTeamId;
}

function buildAuctionPayload({ category, notification, language, badge, auction, now, viewerTeamId }) {
  const lang = normalizeLanguage(language);
  const own = renderNotificationText(notification, lang);
  const params = messageParams(notification);
  const rider = String(params.riderName ?? params.rider ?? "").trim();
  const id = notification.related_id;
  const base = { tag: category.key, url: id ? auctionUrl(id) : category.url, badge, renotify: true };
  if (!rider) return { ...own, ...base };
  if (!OUTBID_TITLE_CODES.has(notification.metadata.titleCode)) {
    // #9580: en aaben auktion (oenskeliste, autobud der holdt) viser ogsaa tiden tilbage,
    // som patch note 7.642 lover; en vundet eller lukket auktion har ingen.
    const timeLeft = OPEN_AUCTION_STATUSES.has(auction?.status) ? formatTimeLeft(auction.calculated_end, now, lang) : null;
    const title = timeLeft
      ? translate("push.auction.riderFirstTime", { rider, title: own.title, time: timeLeft }, { language: lang })
      : translate("push.auction.riderFirst", { rider, title: own.title }, { language: lang });
    return { title: title.slice(0, 120), body: own.body, ...base };
  }
  const time = canBidAgain(auction, viewerTeamId) ? formatTimeLeft(auction.calculated_end, now, lang) : null;
  const amount = Number(params.amount);
  const hasBid = typeof params.bidderName === "string" && params.bidderName && Number.isFinite(amount) && amount > 0;
  return {
    title: translate(time ? "push.auction.outbid.title" : "push.auction.outbid.titleNoTime", { rider, time }, { language: lang }).slice(0, 120),
    body: hasBid
      ? translate("push.auction.outbid.body", { bidder: params.bidderName, amount: new Intl.NumberFormat(lang).format(amount) }, { language: lang }).slice(0, 300)
      : own.body,
    ...base,
    // Er tiden gaaet, er der intet at byde paa: beskeden aabner bare auktionen.
    ...(id && time
      ? {
          actions: [
            { action: "bid", title: translate("push.auction.action.bidAgain", {}, { language: lang }), url: auctionUrl(id, { bid: true }) },
            { action: "open", title: translate("push.auction.action.open", {}, { language: lang }), url: auctionUrl(id) },
          ],
        }
      : {}),
  };
}

/** Ét push for én kategori: den nyeste notifikations egen tekst. */
export function buildInstantPayload({ category, notifications, language, badge = null, auctions = new Map(), now = new Date(), viewerTeamId = null, seasonDigest = false }) {
  const latest = notifications[notifications.length - 1];
  if (AUCTION_PUSH_CATEGORIES.has(category.key)) {
    return buildAuctionPayload({ category, notification: latest, language, badge, auction: auctions.get(latest.related_id), now, viewerTeamId });
  }
  // #9514: årsmødet kræver svar, så det vises frem for skiftets øvrige beskeder,
  // men aldrig frem for en alvorlig besked fra bestyrelsen i samme kørsel.
  const digestBoard = seasonDigest && category.key === "board";
  const critical = digestBoard ? notifications.findLast((n) => n.type === "board_critical") : null;
  const meeting = digestBoard && !critical ? boardMeetingText(notifications, normalizeLanguage(language)) : null;
  const { title, body } = meeting ?? renderNotificationText(critical ?? latest, language);
  return { title, body, tag: category.key, url: category.url, badge, renotify: true };
}

function uniqueNames(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const name = typeof value === "string" ? value.trim() : "";
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

// Navnene i dagens advarsler: rytterne i kontraktadvarsler, loebene i udtagelsesadvarsler.
function deadlineNames(type, notifications) {
  const values = [];
  for (const n of notifications) {
    const params = messageParams(n);
    if (type === "contract_expiring") {
      if (Array.isArray(params.contractRiders)) values.push(...params.contractRiders.map((r) => (r && typeof r === "object" ? r.rider : r)));
      else values.push(params.rider);
    } else if (type === "selection_warning") {
      values.push(params.race);
    }
  }
  return uniqueNames(values);
}

/**
 * #7250: en paamindelse med dato (changeDate) er den fulde liste over kontrakter, der
 * udloeber ved skiftet. Derfor: kun advarsler om samme saeson som den nyeste, og fra
 * paamindelsen og frem. En aeldre enkeltadvarsel er enten med i listen eller forlaenget
 * siden. Advarsler om samme saeson udloeber ved samme skifte, saa datoen gaelder dem alle.
 */
function contractDeadlineScope(notifications) {
  const params = (n) => n.metadata?.messageParams ?? {};
  const season = params(notifications[notifications.length - 1]).season ?? null;
  const sameSeason = notifications.filter((n) => (params(n).season ?? null) === season);
  const dated = sameSeason.findLastIndex((n) => params(n).changeDate);
  return dated === -1
    ? { notifications, changeDate: null }
    : { notifications: sameSeason.slice(dated), changeDate: params(sameSeason[dated]).changeDate };
}

function formatNameList(names, language) {
  const shown = names.slice(0, DEADLINE_NAMES_SHOWN);
  const rest = names.length - shown.length;
  if (rest > 0) shown.push(translate("push.deadline.more", { count: rest }, { language }));
  try {
    return new Intl.ListFormat(language, { style: "long", type: "conjunction" }).format(shown);
  } catch {
    // best-effort: en runtime uden ListFormat for sproget faar en simpel kommaliste.
    return shown.join(", ");
  }
}

/**
 * Én selvopdaterende push for én frist-type (#8784). `notifications` er dagens
 * ulaeste advarsler af typen (aeldst foerst, inkl. den nye). Én advarsel = dens
 * egen tekst; flere = samlet tekst med antal og navne ("3 contracts expiring").
 */
export function buildDeadlinePayload({ type, notifications, language, badge = null, renotify = true, seasonDigest = false }) {
  const lang = normalizeLanguage(language);
  const category = CATEGORY_BY_KEY.get(DEADLINE_CATEGORY);
  const base = { tag: deadlineTag(type), url: category.url, badge, renotify };
  // #9514: mangler flere hold ryttere, siger den ene push det om dem alle.
  const missing = seasonDigest && type === "squad_below_minimum" ? missingSquadText(notifications, lang) : null;
  if (missing) return { ...missing, ...base };
  const latest = notifications[notifications.length - 1];
  const scope = type === "contract_expiring" ? contractDeadlineScope(notifications) : { notifications, changeDate: null };
  const names = deadlineNames(type, scope.notifications);
  const summarised = type === "contract_expiring" || type === "selection_warning";
  // En enkelt advarsel (eller en type uden navne at samle) viser sin egen tekst.
  if (!summarised || names.length < 2) return { ...renderNotificationText(latest, lang), ...base };
  return {
    title: translate(`push.deadline.${type}.title`, { count: names.length }, { language: lang }).slice(0, 120),
    body: translate(`push.deadline.${type}.${scope.changeDate ? "bodyDated" : "body"}`, { names: formatNameList(names, lang), changeDate: scope.changeDate }, { language: lang }).slice(0, 300),
    ...base,
  };
}

/** Resumé: "3 race results · 1 transfer offer" under én overskrift. */
export function buildDigestPayload({ countsByCategory, language, badge = null }) {
  const lang = normalizeLanguage(language);
  const parts = [];
  for (const category of PUSH_CATEGORIES) {
    const count = countsByCategory[category.key] ?? 0;
    if (count > 0) parts.push(translate(`push.digest.count.${category.key}`, { count }, { language: lang }));
  }
  const used = PUSH_CATEGORIES.filter((c) => (countsByCategory[c.key] ?? 0) > 0);
  const tag = used.length === 1 ? used[0].key : DIGEST_TAG;
  const url = used.length === 1 ? used[0].url : "/notifications";
  return { title: translate("push.digest.title", {}, { language: lang }), body: parts.join(" · "), tag, url, badge, renotify: true };
}

/** Testbesked fra indstillingssiden (#9238): spillerens egne enheder, eget tag. */
export function buildTestPayload({ language }) {
  const lang = normalizeLanguage(language);
  return {
    title: translate("push.test.title", {}, { language: lang }),
    body: translate("push.test.body", {}, { language: lang }),
    tag: "test",
    url: "/notifications",
    badge: null,
  };
}

// ── Udsendelse ───────────────────────────────────────────────────────────────

export function isUserEligibleForStage(stage, user) {
  if (stage === true || stage === "on") return true;
  return evaluateFlagStage(stage, { isBetaTester: user?.role === "admin" || user?.is_beta_tester === true });
}

/**
 * Tallet paa app-ikonet (#8784, ejer 5/12): kun det der staar under "Skal
 * handles". Samme opslag som forsiden og indbakken (getPendingInboxItems), aldrig
 * en ny optaelling. null = ukendt, og saa lader service workeren tallet staa.
 */
async function countActionItems(supabase, userId) {
  try {
    const { data: team, error } = await supabase.from("teams").select("id").eq("user_id", userId).maybeSingle();
    if (error) throw new Error(`teams: ${error.message}`);
    const { counts } = await getPendingInboxItems({ supabase, teamId: team?.id });
    return counts.total;
  } catch (error) {
    // best-effort: ikonets tal maa aldrig stoppe selve beskeden. Rapporteres til Sentry.
    captureException(error, { tags: { flow: "push", stage: "badge" } });
    return null;
  }
}

/**
 * Send ét payload til alle spillerens abonnementer og opdater dem.
 * @returns {Promise<"sent"|"gone"|"failed">}
 */
async function deliverToUser({ supabase, subscriptions, payload, category, vapid, now, send }) {
  let anyOk = false;
  let allGone = subscriptions.length > 0;
  for (const sub of subscriptions) {
    const result = await send(sub, JSON.stringify(payload), vapid, {
      topic: payload.tag,
      urgency: category?.urgency ?? "normal",
      ttlSeconds: category?.ttlSeconds ?? 12 * 60 * 60,
    });
    let error = null;
    if (result.ok) {
      anyOk = true;
      allGone = false;
      ({ error } = await supabase.from("push_subscriptions")
        .update({ last_success_at: now.toISOString(), failure_count: 0 }).eq("id", sub.id));
    } else if (result.gone || (sub.failure_count ?? 0) + 1 >= MAX_SUBSCRIPTION_FAILURES) {
      // 404/410 = abonnementet er vaek (GDPR: slet endpointet med det samme).
      ({ error } = await supabase.from("push_subscriptions").delete().eq("id", sub.id));
    } else {
      allGone = false;
      ({ error } = await supabase.from("push_subscriptions")
        .update({ failure_count: (sub.failure_count ?? 0) + 1 }).eq("id", sub.id));
    }
    // Beskeden er allerede sendt (eller afvist); en fejlet bogfoering af
    // abonnementet maa ikke stoppe de oevrige enheder. Rapporteres til Sentry.
    if (error) captureException(new Error(`push_subscriptions bookkeeping: ${error.message}`), { tags: { flow: "push", stage: "subscription" } });
  }
  return anyOk ? "sent" : allGone ? "gone" : "failed";
}

async function readCursor(supabase) {
  const { data, error } = await supabase
    .from("app_config").select("value, updated_at").eq("key", PUSH_CURSOR_KEY).maybeSingle();
  if (error) throw new Error(`push cursor: ${error.message}`);
  const value = data?.value;
  if (value && typeof value === "object" && typeof value.at === "string") {
    return { at: value.at, id: value.id ?? null, version: data.updated_at ?? null };
  }
  return null;
}

async function initCursor(supabase, now) {
  const { error } = await supabase.from("app_config").upsert(
    {
      key: PUSH_CURSOR_KEY,
      value: { at: now.toISOString(), id: null },
      description: "Internal cursor for the web push sweep (#6590): last processed notification. Not a flag.",
      updated_at: now.toISOString(),
    },
    { onConflict: "key", ignoreDuplicates: true },
  );
  if (error) throw new Error(`push cursor init: ${error.message}`);
}

/**
 * Flyt cursoren FOER der sendes (compare-and-swap paa updated_at). Under et
 * deploy koerer den gamle og den nye proces samtidig et kort oejeblik; kun det
 * tick der vinder claim'en sender, saa ingen spiller faar samme push to gange.
 * Doer processen efter claim'en, mistes de push (indbakken har dem stadig):
 * hellere ét for lidt end ét for meget.
 */
async function claimCursor(supabase, next, previousVersion, now) {
  let query = supabase.from("app_config").update({ value: next, updated_at: now.toISOString() }).eq("key", PUSH_CURSOR_KEY);
  query = previousVersion ? query.eq("updated_at", previousVersion) : query.is("updated_at", null);
  const { data, error } = await query.select("key");
  if (error) throw new Error(`push cursor claim: ${error.message}`);
  return Array.isArray(data) && data.length === 1;
}

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const k = row[key];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  return map;
}

// PostgREST svarer hoejst 1000 raekker, og lange .in()-lister giver for lange
// URL'er: alle tre opslag chunkes (100 id'er) og pagineres (fetchAllRowsChunkedIn).
// Ellers kunne en afkortet push_deliveries-liste give et for lavt doegntal og
// dermed flere end PUSH_DAILY_CAP push til en spiller.
async function loadRecipients(supabase, userIds, now, { deadlineTypes = false } = {}) {
  if (!userIds.length) return { users: new Map(), subs: new Map(), sentToday: new Map(), deadlineLastAlert: new Map() };
  const subRows = await fetchAllRowsChunkedIn(userIds, (ids) =>
    supabase.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth, failure_count").in("user_id", ids).order("id"),
  );
  const subs = groupBy(subRows, "user_id");
  const withSubs = [...subs.keys()];
  if (!withSubs.length) return { users: new Map(), subs, sentToday: new Map(), deadlineLastAlert: new Map() };

  // schema-columns-ok: push_prefs + timezone tilfoejes af database/2026-10-13-6590-push-notifications.sql
  // (apply post-merge, #2642); snapshot opdateres efter apply. Sweepen er bag et flag der er off til da.
  const userRows = await fetchAllRowsChunkedIn(withSubs, (ids) =>
    supabase.from("users").select("id, language, timezone, push_prefs, role, is_beta_tester").in("id", ids).order("id"),
  );
  const users = new Map(userRows.map((u) => [u.id, u]));

  // Lidt over et doegn tilbage; det praecise doegn regnes i spillerens zone.
  const since = new Date(now.getTime() - 26 * 60 * 60 * 1000).toISOString();
  const deliveryRows = await fetchAllRowsChunkedIn(withSubs, (ids) =>
    supabase
      .from("push_deliveries")
      .select("id, user_id, sent_at, category, notification_ids")
      .in("user_id", ids)
      .eq("status", "sent")
      .gte("sent_at", since)
      .order("id"),
  );
  const sentToday = new Map();
  const recentAlerts = []; // vibrerende frist-push inden for DEADLINE_REALERT_MS
  const realertFloor = now.getTime() - DEADLINE_REALERT_MS;
  for (const row of deliveryRows) {
    const sentAt = Date.parse(row.sent_at);
    if (row.category === DEADLINE_CATEGORY && sentAt >= realertFloor && Array.isArray(row.notification_ids)) recentAlerts.push(row);
    // Lydloese frist-opdateringer taeller ikke i loftet.
    if (row.category === DEADLINE_UPDATE_CATEGORY) continue;
    const user = users.get(row.user_id);
    const dayStart = startOfLocalDay(now, normalizeTimeZone(user?.timezone)).getTime();
    if (sentAt < dayStart) continue;
    sentToday.set(row.user_id, (sentToday.get(row.user_id) ?? 0) + 1);
  }
  // Kun den friske sweep har brug for typerne; resumé-sweepen sparer opslaget.
  const deadlineLastAlert = deadlineTypes ? await loadDeadlineLastAlert(supabase, recentAlerts) : new Map();
  return { users, subs, sentToday, deadlineLastAlert };
}

// Hvornaar vibrerede hver frist-type sidst (inden for de seneste 10 min)?
// push_deliveries kender kun kategorien, saa typen slaas op paa de leverede
// notifikationer. Kun de seneste minutters frist-push: en lille liste.
async function loadDeadlineLastAlert(supabase, rows) {
  const out = new Map();
  const allIds = [...new Set(rows.flatMap((r) => r.notification_ids))];
  if (!allIds.length) return out;
  const notes = await fetchAllRowsChunkedIn(allIds, (ids) => supabase.from("notifications").select("id, type").in("id", ids).order("id"));
  const typeById = new Map(notes.map((r) => [r.id, r.type]));
  for (const row of rows) {
    const sentAt = Date.parse(row.sent_at);
    if (!out.has(row.user_id)) out.set(row.user_id, new Map());
    const byType = out.get(row.user_id);
    for (const type of new Set(row.notification_ids.map((id) => typeById.get(id)).filter(Boolean))) {
      if (!(byType.get(type) >= sentAt)) byType.set(type, sentAt);
    }
  }
  return out;
}

// Dagens ulaeste advarsler af én frist-type for én spiller (aeldst foerst):
// grundlaget for den samlede tekst. Faar opslaget en fejl, bruges kun de nye.
async function loadDeadlineAggregate(supabase, { userId, type, timeZone, now, fallback }) {
  const { data, error } = await supabase
    .from("notifications")
    .select("id, type, title, message, metadata, created_at")
    .eq("user_id", userId)
    .eq("type", type)
    .eq("is_read", false)
    .gte("created_at", startOfLocalDay(now, timeZone).toISOString())
    .order("created_at", { ascending: true })
    .limit(DEADLINE_AGGREGATE_CAP);
  if (error || !Array.isArray(data) || !data.length) return fallback;
  const ids = new Set(data.map((r) => r.id));
  return [...data, ...fallback.filter((n) => !ids.has(n.id))];
}

async function recordDelivery(supabase, { userId, category, notificationIds, status, now }) {
  const { error } = await supabase.from("push_deliveries").insert({
    user_id: userId,
    category,
    notification_ids: notificationIds,
    status,
    sent_at: now.toISOString(),
  });
  if (error) throw new Error(`push_deliveries insert: ${error.message}`);
}

/**
 * Ét tick. Returnerer en lille opsummering til cron-loggen (ingen persondata).
 *
 * @param {object} p
 * @param {object} p.supabase
 * @param {Date} [p.now]
 * @param {object} [p.env]       process.env (VAPID_*)
 * @param {Function} [p.send]    sendWebPush (injiceres i tests)
 */
export async function runPushSweep({ supabase, now = new Date(), env = process.env, send = sendWebPush } = {}) {
  const stage = await readFlagStage(supabase, PUSH_FLAG_KEY);
  if (!evaluateFlagStage(stage, { engineWrite: true })) return { skipped: "flag_off" };
  const vapid = readVapidConfig(env);
  if (!vapid) return { skipped: "vapid_missing" };

  const summary = { scanned: 0, sent: 0, queued: 0, digests: 0, failed: 0 };

  // 1) Nye notifikationer siden cursoren.
  const cursor = await readCursor(supabase);
  const floorIso = new Date(now.getTime() - SWEEP_MAX_LOOKBACK_MS).toISOString();
  if (!cursor) {
    // Foerste koersel: start fra nu. Gamle notifikationer sendes aldrig.
    await initCursor(supabase, now);
  } else {
    const fromCursor = Date.parse(cursor.at) >= Date.parse(floorIso);
    const lowerIso = fromCursor ? cursor.at : floorIso;
    const { data: rows, error } = await supabase
      .from("notifications")
      .select("id, user_id, type, title, message, related_id, created_at, metadata")
      .in("type", PUSH_NOTIFICATION_TYPES)
      .gte("created_at", lowerIso)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(SWEEP_BATCH);
    if (error) throw new Error(`notifications: ${error.message}`);
    const fresh = (rows ?? []).filter(
      (r) => !(fromCursor && r.created_at === cursor.at && cursor.id && String(r.id) <= String(cursor.id)),
    );
    summary.scanned = fresh.length;
    if (fresh.length) {
      const last = fresh[fresh.length - 1];
      if (await claimCursor(supabase, { at: last.created_at, id: last.id }, cursor.version, now)) {
        await processFresh({ supabase, rows: fresh, stage, vapid, now, send, summary });
      } else {
        summary.scanned = 0; // et andet tick (fx under et deploy) tog dem
      }
    }
  }

  // 2) Resuméer der er klar.
  await flushDigests({ supabase, stage, vapid, now, send, summary });

  // 3) Oprydning én gang i timen.
  if (now.getUTCMinutes() === 0) {
    const cutoff = new Date(now.getTime() - DELIVERY_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { error } = await supabase.from("push_deliveries").delete().lt("sent_at", cutoff);
    if (error) captureException(new Error(`push_deliveries cleanup: ${error.message}`), { tags: { flow: "push", stage: "cleanup" } });
  }
  return summary;
}

// Et langsomt tick (mange abonnementer, langsom push-tjeneste) maa ikke faa det
// naeste minut-tick til at starte oveni i samme proces.
let sweepInFlight = false;

export async function runPushSweepOnce(args) {
  if (sweepInFlight) return { skipped: "in_flight" };
  sweepInFlight = true;
  try {
    return await runPushSweep(args);
  } finally {
    sweepInFlight = false;
  }
}

// #10080: op til 500 id'er i ét .in() giver en for lang adresse ("fetch failed" ved ca. 400).
// Selve opslaget deles op af readAllIn; her får fejlen kun tabellens navn på som før.
async function withLabel(label, read) {
  try {
    return await read;
  } catch (error) {
    throw new Error(`${label}: ${error.message}`, { cause: error });
  }
}

async function processFresh({ supabase, rows, stage, vapid, now, send, summary }) {
  const byUser = groupBy(rows, "user_id");
  const { users, subs, sentToday, deadlineLastAlert } = await loadRecipients(supabase, [...byUser.keys()], now, { deadlineTypes: true });

  const auctionIds = [
    // #9580: ogsaa oenskeliste-auktioner, saa deres push kan vise tiden tilbage.
    ...new Set(rows.filter((r) => AUCTION_LOOKUP_TYPES.has(r.type) && r.related_id).map((r) => r.related_id)),
  ];
  const auctions = new Map();
  if (auctionIds.length) {
    const auctionRows = await withLabel("auctions", readAllIn(auctionIds, "id", () =>
      supabase.from("auctions").select("id, calculated_end, status, current_bidder_id")));
    for (const a of auctionRows) auctions.set(a.id, a);
  }
  // Hvert overbudt holds id, saa beskeden kan se, om spilleren foerer igen (kontrol 18/12).
  const teamByUser = new Map();
  const outbidUserIds = [...new Set(rows.filter((r) => OUTBID_TYPES.has(r.type)).map((r) => r.user_id))];
  if (outbidUserIds.length) {
    // Ét hold pr. spiller.
    const teamRows = await withLabel("teams", readAllIn(outbidUserIds, "user_id", () =>
      supabase.from("teams").select("id, user_id")));
    for (const t of teamRows) teamByUser.set(t.user_id, t.id);
  }

  // #9514: kontakten læses kun, når en af de to berørte typer er med. Kan den
  // ikke læses, sendes de hidtidige tekster.
  let digestStage = "off";
  if (rows.some((r) => SEASON_DIGEST_PUSH_TYPES.has(r.type))) {
    try {
      digestStage = await readFlagStage(supabase, SEASON_DIGEST_FLAG_KEY);
    } catch (error) {
      captureException(error, { tags: { flow: "push", stage: "season-digest-flag" } });
    }
  }

  const queueRows = [];
  for (const [userId, notifications] of byUser) {
    const user = users.get(userId);
    const userSubs = subs.get(userId) ?? [];
    if (!user || !userSubs.length || !isUserEligibleForStage(stage, user)) continue;
    const timeZone = normalizeTimeZone(user.timezone);
    const seasonDigest = isUserEligibleForStage(digestStage, user);
    const plan = planUserNotifications({
      notifications,
      prefs: resolveCategoryPrefs(user.push_prefs),
      timeZone,
      sentToday: sentToday.get(userId) ?? 0,
      now,
      auctions,
      quietHours: resolveQuietHours(user.push_prefs),
      deadlineLastAlertAt: deadlineLastAlert.get(userId),
    });
    for (const item of plan.queue) {
      queueRows.push({
        user_id: userId,
        notification_id: item.notification.id,
        category: item.category.key,
        reason: item.reason,
        queued_at: now.toISOString(),
      });
    }
    for (const { category, notifications: items, deadlineType, renotify } of plan.send) {
      try {
        const badge = await countActionItems(supabase, userId);
        let payload;
        let deliveryCategory = category.key;
        if (deadlineType) {
          const today = await loadDeadlineAggregate(supabase, { userId, type: deadlineType, timeZone, now, fallback: items });
          payload = buildDeadlinePayload({ type: deadlineType, notifications: today, language: user.language, badge, renotify, seasonDigest });
          if (!renotify) deliveryCategory = DEADLINE_UPDATE_CATEGORY;
        } else {
          payload = buildInstantPayload({ category, notifications: items, language: user.language, badge, auctions, now, viewerTeamId: teamByUser.get(userId) ?? null, seasonDigest });
        }
        const status = await deliverToUser({ supabase, subscriptions: userSubs, payload, category, vapid, now, send });
        await recordDelivery(supabase, { userId, category: deliveryCategory, notificationIds: items.map((n) => n.id), status, now });
        if (status === "sent") summary.sent += 1;
        else summary.failed += 1;
      } catch (error) {
        summary.failed += 1;
        captureException(error, { tags: { flow: "push", stage: "instant" }, extra: { category: category.key } });
      }
    }
  }
  if (queueRows.length) {
    const { error } = await supabase.from("push_queue").upsert(queueRows, { onConflict: "user_id,notification_id", ignoreDuplicates: true });
    if (error) throw new Error(`push_queue insert: ${error.message}`);
    summary.queued += queueRows.length;
  }
}

async function flushDigests({ supabase, stage, vapid, now, send, summary }) {
  const { data: queued, error } = await supabase
    .from("push_queue").select("id, user_id, notification_id, category, reason, queued_at")
    .order("queued_at", { ascending: true }).limit(QUEUE_BATCH);
  if (error) throw new Error(`push_queue: ${error.message}`);
  if (!queued?.length) return;
  const byUser = groupBy(queued, "user_id");
  const { users, subs, sentToday } = await loadRecipients(supabase, [...byUser.keys()], now);

  for (const [userId, rows] of byUser) {
    const user = users.get(userId);
    const userSubs = subs.get(userId) ?? [];
    const queueIds = rows.map((r) => r.id);
    if (!user || !userSubs.length || !isUserEligibleForStage(stage, user)) {
      // Ingen modtager laengere (afmeldt, eller ude af beta): koeen er doed.
      if (!user || !userSubs.length) {
        const { error: deadErr } = await supabase.from("push_queue").delete().in("id", queueIds);
        if (deadErr) captureException(new Error(`push_queue cleanup: ${deadErr.message}`), { tags: { flow: "push", stage: "queue-cleanup" } });
      }
      continue;
    }
    const timeZone = normalizeTimeZone(user.timezone);
    if (!isDigestDue({ rows, now, timeZone, sentToday: sentToday.get(userId) ?? 0, quietHours: resolveQuietHours(user.push_prefs) })) continue;
    try {
      // Claim: slet koe-raekkerne FOER der sendes. Kun de raekker DETTE tick
      // faktisk slettede kommer med, saa to samtidige tick aldrig sender samme resumé.
      const { data: claimed, error: claimErr } = await supabase.from("push_queue").delete().in("id", queueIds).select("id");
      if (claimErr) throw new Error(`push_queue claim: ${claimErr.message}`);
      const claimedIds = new Set((claimed ?? []).map((r) => r.id));
      const mine = rows.filter((r) => claimedIds.has(r.id));
      if (!mine.length) continue;
      // Kun det spilleren ikke allerede har set i appen kommer med.
      const notificationIds = mine.slice(0, DIGEST_LOOKUP_CAP).map((r) => r.notification_id);
      const notes = await withLabel("notifications (digest)", readAllIn(notificationIds, "id", () =>
        supabase.from("notifications").select("id, is_read")));
      const unreadIds = new Set(notes.filter((n) => n.is_read === false).map((n) => n.id));
      const prefs = resolveCategoryPrefs(user.push_prefs);
      const countsByCategory = {};
      const included = [];
      for (const row of mine) {
        if (!unreadIds.has(row.notification_id) || prefs[row.category] !== true) continue;
        countsByCategory[row.category] = (countsByCategory[row.category] ?? 0) + 1;
        included.push(row.notification_id);
      }
      if (included.length) {
        const badge = await countActionItems(supabase, userId);
        const payload = buildDigestPayload({ countsByCategory, language: user.language, badge });
        const category = CATEGORY_BY_KEY.get(payload.tag) ?? null;
        const status = await deliverToUser({ supabase, subscriptions: userSubs, payload, category, vapid, now, send });
        await recordDelivery(supabase, { userId, category: payload.tag, notificationIds: included, status, now });
        if (status === "sent") summary.digests += 1;
        else summary.failed += 1;
      }
    } catch (err) {
      summary.failed += 1;
      captureException(err, { tags: { flow: "push", stage: "digest" } });
    }
  }
}

/**
 * #9238: send en testbesked til spillerens egne enheder. Taeller ikke i
 * doegnloftet og ignorerer stille timer (spilleren trykkede selv paa knappen).
 * @returns {Promise<{ status: "sent"|"gone"|"failed"|"no_device"|"unavailable" }>}
 */
export async function sendTestPush({ supabase, userId, env = process.env, send = sendWebPush, now = new Date() }) {
  const vapid = readVapidConfig(env);
  if (!vapid) return { status: "unavailable" };
  const { data: subscriptions, error } = await supabase
    .from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth, failure_count").eq("user_id", userId).order("id").limit(20); // én spillers enheder: begrænset
  if (error) throw new Error(`push_subscriptions: ${error.message}`);
  if (!subscriptions?.length) return { status: "no_device" };
  const { data: user, error: userError } = await supabase.from("users").select("language").eq("id", userId).maybeSingle();
  if (userError) throw new Error(`users: ${userError.message}`);
  const payload = buildTestPayload({ language: user?.language });
  const status = await deliverToUser({ supabase, subscriptions, payload, category: null, vapid, now, send });
  return { status };
}

// ── Abonnementer (bruges af routes/pushRoutes.ts) ────────────────────────────

/** Valider et PushSubscription-JSON fra browseren. Returnerer null hvis ugyldigt. */
export function parseSubscription(input) {
  const endpoint = input?.endpoint;
  const p256dh = input?.keys?.p256dh;
  const auth = input?.keys?.auth;
  if (!isValidPushEndpoint(endpoint)) return null;
  if (typeof p256dh !== "string" || !/^[A-Za-z0-9_-]{80,100}={0,2}$/.test(p256dh)) return null;
  if (typeof auth !== "string" || !/^[A-Za-z0-9_-]{16,32}={0,2}$/.test(auth)) return null;
  return { endpoint, p256dh: p256dh.replace(/=+$/, ""), auth: auth.replace(/=+$/, "") };
}

/**
 * Er push slaaet til for denne spiller (flag + VAPID)?
 * @param {any} supabase
 * @param {{ isBetaTester?: boolean, env?: Record<string, string | undefined> }} [opts]
 * @returns {Promise<{ enabled: boolean, publicKey: string | null }>}
 */
export async function readPushAvailability(supabase, { isBetaTester = false, env = process.env } = {}) {
  const stage = await readFlagStage(supabase, PUSH_FLAG_KEY);
  const vapid = readVapidConfig(env);
  const flagOn = evaluateFlagStage(stage, { isBetaTester: Boolean(isBetaTester) });
  return { enabled: Boolean(flagOn && vapid), publicKey: flagOn && vapid ? vapid.publicKey : null };
}
