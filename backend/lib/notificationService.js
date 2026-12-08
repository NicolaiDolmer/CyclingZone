import { isKnownNotificationType, AUCTION_TERMINATOR_SUPERSEDES } from "./notificationTypes.js";
import { findForumMentions, loadMentionableManagers, uniqueMentionTargets } from "./forumMentions.js";
import { buildKeyedNotification } from "./notificationKeys.js";

export { buildKeyedNotification };
import { captureException } from "./sentry.js";
import { SUPABASE_IN_CHUNK_SIZE, fetchAllRows } from "./supabasePagination.js";
import { buildRaceResultNarrative, buildStageResultNarrative, buildPersonalResultText, capitalize, isHeadlineAboutOwnRiders } from "./raceNarrativeNotification.js";
import { fetchRaceTopResults, formatTopResults } from "./raceInboxTopResults.js";
import { buildContractRosterNotification, contractNoticeRider } from "./contractNoticeRoster.js";
import { fetchShieldedRecipients } from "./spoilerShield7859.ts"; // #7859

const RECENT_DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

// ─── #3434 · Kortlivet per-sweep cache for notifyTeamOwner ──────────────────
// Prod-loggen viste hundredvis af enkeltvise `teams.user_id`-opslag pr.
// notifikations-sweep, inkl. samme team_id slået op to gange inden for samme
// sekund-vindue. Denne cache genbruger opslaget for gentagne kald med samme
// teamId, uden at ændre kaldersignaturer (#3434-anbefaling, laveste risiko).
//
// Sikkerhed (vigtigste egenskab): cachen må ALDRIG give en manager en anden
// managers notifikation, hvis et hold skifter ejer (fx akademi-overtagelse)
// mellem to kald. Den er derfor bevidst IKKE en ubegrænset proces-levetid-
// cache — hvert opslag har en kort TTL, så den udløber i sig selv og aldrig
// kan lække data på tværs af sweeps (som typisk kører med minutters mellemrum
// eller længere). TTL'en baseres på `now`-parameteren (business-tid), som i
// produktion er `new Date()` pr. kald — dvs. reelt vægur-tid — men gør cachen
// deterministisk testbar uden at mocke Date.
//
// Nøglen er (supabase-klient-instans, teamId) via en WeakMap, ikke bare
// teamId — ellers ville to helt urelaterede kald der begge bruger fx
// "team-1" (typisk i tests, hvor hver test bygger sin egen mock-supabase med
// sit eget team-1) kunne dele cache-bucket og læse en anden kontekst/klients
// data. Produktionens ægte supabase-klient er én langlevet instans pr. proces,
// så det ændrer ikke opførslen der — kun isolerer korrekt mellem forskellige
// klient-instanser (tests, eller fremtidige per-request klienter).
const TEAM_OWNER_CACHE_TTL_MS = 5000;
let teamOwnerCacheBySupabase = new WeakMap(); // supabase -> Map<teamId, { userId, expiresAt }>

function getCachedTeamOwnerId(supabase, teamId, nowMs) {
  const cache = teamOwnerCacheBySupabase.get(supabase);
  if (!cache) return undefined;
  const entry = cache.get(teamId);
  if (!entry) return undefined;
  if (entry.expiresAt <= nowMs) {
    cache.delete(teamId);
    return undefined;
  }
  return entry.userId;
}

function setCachedTeamOwnerId(supabase, teamId, userId, nowMs) {
  let cache = teamOwnerCacheBySupabase.get(supabase);
  if (!cache) {
    cache = new Map();
    teamOwnerCacheBySupabase.set(supabase, cache);
  }
  cache.set(teamId, { userId, expiresAt: nowMs + TEAM_OWNER_CACHE_TTL_MS });
}

/**
 * Test-/drift-hjælper: tøm team-ejer-cachen eksplicit. Ikke nødvendig i normal
 * drift (TTL'en + per-klient-nøglen rydder selv op), men gør tests
 * deterministiske. Uden argument nulstilles ALT (ny WeakMap); med en
 * `supabase`-instans ryddes kun den klients bucket.
 */
export function resetTeamOwnerCache(supabase) {
  if (supabase) {
    teamOwnerCacheBySupabase.delete(supabase);
  } else {
    teamOwnerCacheBySupabase = new WeakMap();
  }
}

function buildRecentDuplicateLookup({
  supabase,
  userId,
  type,
  title,
  message,
  relatedId,
  sinceIso,
}) {
  let query = supabase
    .from("notifications")
    .select("id")
    .eq("user_id", userId)
    .eq("type", type)
    .eq("title", title)
    .eq("message", message)
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false });

  query = relatedId ? query.eq("related_id", relatedId) : query.is("related_id", null);

  return query.limit(1);
}

/**
 * @typedef {{delivered:boolean, deduped?:boolean, reason?:string, failed?:boolean}} ContractNoticeDelivery
 * @typedef {(args: Parameters<typeof notifyTeamOwner>[0]) => ContractNoticeDelivery|void|Promise<ContractNoticeDelivery|void>} ContractNoticeNotify
 * @typedef {{id:string, team_id?:string|null, firstname?:string|null, lastname?:string|null, squad?:string|null, is_academy?:boolean|null, market_value?:number|string|null, contract_end_season?:number|null}} ContractNoticeRiderInput
 */

/** @param {unknown} error */
function contractNoticeErrorMessage(error) {
  return error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
}

/**
 * Deliver a notification. Caller can pass either:
 *   - title + message (legacy, formatted strings — sufficient on its own)
 *   - title + message + metadata.{titleCode, titleParams, messageCode, messageParams}
 *     for #666 locale-aware rendering (frontend prefers metadata via i18next).
 *
 * Dedup uses (type, title, message, related_id) — backend should keep title/message
 * informative enough (typically an EN fallback) that distinct events produce
 * distinct rows.
 */
export async function notifyUser({
  supabase,
  userId,
  type,
  title,
  message,
  relatedId = /** @type {string|null} */ (null),
  metadata = /** @type {object|null} */ (null),
  cutoverKey = /** @type {string|null} */ (null),
  dedupeWindowMs = RECENT_DUPLICATE_WINDOW_MS,
  now = new Date(),
}) {
  if (!userId) {
    return { delivered: false, deduped: false, reason: "missing_user" };
  }

  // #3016: en type uden for notifications_type_check afvises tavst af Postgres
  // (per-item try/catch hos kalderne). Gør det højlydt ved kilden — insert
  // forsøges stadig, så adfærden er uændret hvis constrainten er nyere end listen.
  if (!isKnownNotificationType(type)) {
    captureException(new Error(
      `Ukendt notifikationstype "${type}" — mangler i NOTIFICATION_TYPES/notifications_type_check (#3016)`,
    ));
  }

  const insertRow = {
    user_id: userId,
    type,
    title,
    message,
    related_id: relatedId,
  };
  if (metadata && typeof metadata === "object") {
    insertRow.metadata = metadata;
  }

  if (cutoverKey) {
    const { data, error } = await supabase.from("notifications")
      .upsert({ ...insertRow, season_cutover_key: cutoverKey }, {
        onConflict: "user_id,season_cutover_key", ignoreDuplicates: true,
      }).select("id");
    if (error) throw error;
    return data?.length
      ? { delivered: true, deduped: false }
      : { delivered: false, deduped: true, reason: "season_cutover_duplicate" };
  }

  const sinceIso = new Date(now.getTime() - dedupeWindowMs).toISOString();
  const { data: existing, error: lookupError } = await buildRecentDuplicateLookup({
    supabase,
    userId,
    type,
    title,
    message,
    relatedId,
    sinceIso,
  });

  if (lookupError) {
    throw lookupError;
  }

  if (existing?.length) {
    // #6385: et retry efter en fejlet oprydning skal kunne reparere læst-tilstanden.
    if (relatedId && AUCTION_TERMINATOR_SUPERSEDES[type]) {
      await markSupersededAuctionNotificationsRead({ supabase, userId, relatedId, terminatorType: type });
    }
    return { delivered: false, deduped: true, reason: "recent_duplicate" };
  }

  const { error } = await supabase.from("notifications").insert(insertRow);

  if (error) {
    throw error;
  }

  if (relatedId && AUCTION_TERMINATOR_SUPERSEDES[type]) {
    await markSupersededAuctionNotificationsRead({ supabase, userId, relatedId, terminatorType: type });
  }

  return { delivered: true, deduped: false };
}

/**
 * #6385 · Markér de bud-beskeder som en afsluttende auktions-notifikation gør
 * overflødige som læst (indbakken skjuler dem alligevel, men som ulæste
 * talte de med i nav-badgen). Ikke-kritisk: en fejl her må aldrig vælte selve
 * afslutnings-notifikationen, der allerede er leveret.
 */
export async function markSupersededAuctionNotificationsRead({ supabase, userId, relatedId, terminatorType }) {
  const superseded = AUCTION_TERMINATOR_SUPERSEDES[terminatorType];
  if (!superseded || !userId || !relatedId) return { updated: false };
  try {
    const { error } = await supabase
      .from("notifications")
      .update({ is_read: true })
      .eq("user_id", userId)
      .eq("related_id", relatedId)
      .eq("is_read", false)
      .in("type", superseded);
    if (error) throw error;
    return { updated: true };
  } catch (error) {
    captureException(error, {
      tags: { flow: "notifications", stage: "mark-superseded-read" },
      extra: { relatedId, terminatorType },
    });
    return { updated: false, error };
  }
}


/**
 * #4734 · notifyUser med noegle + parametre i stedet for faerdig tekst.
 * Tynd indpakning af buildKeyedNotification + notifyUser, saa nye kaldsteder
 * ikke selv skal huske at saette baade kode og fallback.
 */
export async function notifyUserWithKeys({
  supabase,
  userId,
  type,
  titleCode,
  titleParams = {},
  messageCode,
  messageParams = {},
  relatedId = null,
  metadata = {},
  dedupeWindowMs = RECENT_DUPLICATE_WINDOW_MS,
  now = new Date(),
  notify = notifyUser,
}) {
  const payload = buildKeyedNotification({ titleCode, titleParams, messageCode, messageParams, metadata });
  return notify({ supabase, userId, type, ...payload, relatedId, dedupeWindowMs, now });
}

export async function notifyTeamOwner({
  supabase,
  teamId,
  type,
  title,
  message,
  relatedId = /** @type {string|null} */ (null),
  metadata = /** @type {object|null} */ (null),
  cutoverKey = /** @type {string|null} */ (null),
  dedupeWindowMs = RECENT_DUPLICATE_WINDOW_MS,
  now = new Date(),
}) {
  if (!teamId) {
    return { delivered: false, deduped: false, reason: "missing_team" };
  }

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  let userId = getCachedTeamOwnerId(supabase, teamId, nowMs);

  if (userId === undefined) {
    const { data: team, error } = await supabase
      .from("teams")
      .select("user_id")
      .eq("id", teamId)
      .single();

    if (error) {
      throw error;
    }

    userId = team?.user_id ?? null;
    setCachedTeamOwnerId(supabase, teamId, userId, nowMs);
  }

  return notifyUser({
    supabase,
    userId,
    type,
    title,
    message,
    relatedId,
    metadata,
    ...(cutoverKey ? { cutoverKey } : {}),
    dedupeWindowMs,
    now,
  });
}

// ─── #1836 · Kontraktudløb-notifikation ───────────────────────────────────────

export const CONTRACT_EXPIRING_TYPE = "contract_expiring";

/**
 * #1836 · Byg payloaden for en "kontrakt udløber"-notifikation (tone:danger i UI).
 * Én kilde til ordlyd + metadata-koder + dedup-nøgle, så de tre triggere
 * (sæsonskift, auktion-køb, transfer-køb) producerer identiske rækker.
 *
 * Idempotens: related_id = riderId, og sæson-nummeret indgår i fallback-message
 * (#666-dedup matcher på type+title+message+related_id), så samme rytter i samme
 * sæson dedup'es, men en ny sæson giver en ny række.
 *
 * EN-first fallback (#1068: ingen rå dansk i backend). Locale-aware rendering
 * sker via backendMessages-koderne i metadata (#666).
 */
export function buildContractExpiringNotification({ riderName, riderId, seasonNumber, squad = "senior" }) {
  return {
    type: CONTRACT_EXPIRING_TYPE,
    title: "Contract expiring",
    message: `${riderName} (${squad}) has a contract expiring at the end of season ${seasonNumber}. Extend it on the Contracts tab on My Team.`,
    relatedId: riderId ?? null,
    metadata: {
      riderId: riderId ?? null,
      titleCode: "notif.contractExpiring.title",
      titleParams: {},
      messageCode: "notif.contractExpiring.squadMessage",
      messageParams: { rider: riderName, season: seasonNumber, squadKey: `notif.contractSquad.${squad}` },
    },
  };
}

// Acquisition and squad changes share the same eligibility and non-fatal delivery.
/**
 * @param {{supabase:unknown, rider:ContractNoticeRiderInput, teamId?:string|null, seasonNumber:number, now?:Date, notify?:ContractNoticeNotify}} args
 * @returns {Promise<ContractNoticeDelivery|void>}
 */
export async function notifyIfContractExpiresThisSeason({
  supabase, rider, teamId = rider?.team_id, seasonNumber, now, notify = notifyTeamOwner,
}) {
  if (!teamId || !rider?.id || !Number.isFinite(seasonNumber) || rider.contract_end_season !== seasonNumber) {
    return { delivered: false, reason: "not_expiring" };
  }
  const row = contractNoticeRider(rider);
  const payload = buildContractExpiringNotification({
    riderName: row.rider, riderId: rider.id, seasonNumber, squad: row.squad,
  });
  try {
    return await notify({ supabase, teamId, now, ...payload });
  } catch (err) {
    console.error("Contract expiry notice failed after acquisition or squad change:", contractNoticeErrorMessage(err));
    captureException(err, { tags: { flow: "notifications", stage: "contract-expiring" } });
    return { delivered: false, failed: true };
  }
}

/**
 * Sæsonstart: én samlet besked pr. hold med alle ejede trupper hvis kontrakt
 * udløber i den kommende sæson. eligible tæller ryttere; levering tæller beskeder.
 *
 * Gameplay-ejendomsfilter som ungdomsfrigivelsen; usignerede kandidater og frie
 * ryttere udelukkes via ejerskabs-joinen. Eksisterende notifyUser-dedup bevares.
 * Fejl pr. notifikation isoleres (tælles, stopper
 * ikke resten). `notify` + `fetchOwnedExpiringRiders` er injicerbare for test.
 */
export async function emitContractExpiringNotifications({
  supabase,
  seasonNumber,
  cutover = false,
  notify = notifyUser,
  fetchOwnedExpiringRiders: fetchRiders = fetchOwnedExpiringRiders,
}) {
  const stats = { eligible: 0, delivered: 0, deduped: 0, failed: 0 };
  const riders = await fetchRiders({ supabase, seasonNumber });
  const eligible = (riders || []).filter((r) => r.user_id && r.id);
  stats.eligible = eligible.length;
  const teams = new Map();
  for (const rider of eligible) {
    const key = rider.team_id ?? rider.user_id;
    if (!teams.has(key)) teams.set(key, []);
    teams.get(key).push(rider);
  }
  for (const teamRiders of teams.values()) {
    const rider = teamRiders[0];
    const payload = buildContractRosterNotification({ riders: teamRiders, seasonNumber });
    try {
      const res = await notify({ supabase, userId: rider.user_id, ...payload,
        ...(cutover ? { cutoverKey: "contracts:" + seasonNumber + ":" + (rider.team_id ?? rider.user_id) } : {}) });
      if (res?.delivered) stats.delivered += 1;
      else if (res?.deduped) stats.deduped += 1;
    } catch (err) {
      // #2389 A2: var 100% stille (end ikke logget) — et systemisk problem kunne
      // kun ses som faldende delivered-tal, som ingen overvåger.
      stats.failed += 1;
      console.error(`  ❌ contract-expiring-notifikation fejlede (rytter ${rider.id}):`, contractNoticeErrorMessage(err));
      captureException(err, { tags: { flow: "notifications", stage: "contract-expiring" }, riderId: rider.id });
    }
  }
  return stats;
}

/**
 * Hent ejede ryttere hvis kontrakt udløber i `seasonNumber`, joinet med ejerens
 * user_id (kun menneske-, ikke-frosne hold). Standard-implementering; injicérbar
 * i test for at undgå DB.
 */
export async function fetchOwnedExpiringRiders({ supabase, seasonNumber, includeOverdue = false }) {
  // #7246: pagineret. Uden .range() stoppede PostgREST tavst ved 1.000 rækker, så ~45 %
  // af managerne aldrig fik varsel ved S4→S5 (frigivelsen bruger fetchAllRows og ramte alle).
  let data;
  try {
    data = await fetchAllRows(() => {
      const query = supabase
      .from("riders")
      .select("id, firstname, lastname, team_id, squad, is_academy, market_value, birthdate, contract_end_season, team:team_id!inner(user_id, is_ai, is_frozen, is_bank, is_test_account)")
      .not("team_id", "is", null)
      .eq("team.is_ai", false)
      .eq("team.is_frozen", false)
      .eq("team.is_bank", false)
      .eq("team.is_test_account", false)
      .eq("is_retired", false)
      .order("id");
      return includeOverdue ? query.lte("contract_end_season", seasonNumber) : query.eq("contract_end_season", seasonNumber);
    });
  } catch (err) {
    const error = /** @type {Error} */ (err);
    throw new Error(`Could not load owned expiring-contract riders: ${error.message}`, { cause: err });
  }
  return (data || []).map((r) => ({
    ...r,
    id: r.id,
    firstname: r.firstname,
    lastname: r.lastname,
    user_id: r.team?.user_id ?? null,
  }));
}

// ─── #1952 · Resultat-notifikation når et løb er kørt ─────────────────────────

export const RACE_RESULT_TYPE = "race_result";

/**
 * #1952 · Indsæt in-app "et af dine løb er kørt"-notifikationer til hver
 * menneske-manager der deltog i det netop afviklede løb.
 *
 * Deltager-sættet udledes via race_results -> riders -> teams (samme menneske-
 * manager-diskriminator som resten af motoren: is_ai=false, is_frozen=false), og
 * vi notificerer DISTINCT teams.user_id — én notifikation pr. manager, ikke pr.
 * rytter/etape. related_id = race.id, og metadata deep-linker til løbets resultat
 * (#666 locale-aware rendering via backendMessages-koderne).
 *
 * Idempotens: notifyUser dedup'er på (type, title, message, related_id) inden for
 * 24t, så en gen-finalisering eller recovery-genkørsel ikke dublerer. Fejl pr.
 * manager isoleres (tælles, stopper ikke resten). `notify` +
 * `fetchParticipatingManagers` er injicerbare for test.
 */
export async function emitRaceResultNotifications({
  supabase,
  race,
  notify = notifyUser,
  fetchParticipatingManagers = defaultFetchParticipatingManagers,
  fetchFirstTimeManagers = defaultFetchFirstTimeManagers,
  // #3399: narrativ rubrik ("Krogh takes the sprint") + pr.-manager ranks,
  // afledt af race_stage_moments/race_results (raceNarrativeNotification.js).
  // Returnerer null (ærlig degradering) for gamle/PCM-løb eller når v3 var
  // slukket for etapen — i så fald er adfærden UÆNDRET fra før #3399.
  fetchRaceNarrative = buildRaceResultNarrative,
  // #7085: managerens bedste ryttere (op til 3) i selve beskeden.
  fetchTopResults = fetchRaceTopResults,
  // #7859: modtagere med spoiler-skjoldet faar den neutrale tekst (tomt saet = som i dag).
  fetchShielded = fetchShieldedRecipients,
}) {
  const stats = { eligible: 0, delivered: 0, deduped: 0, failed: 0 };
  if (!race?.id) return stats;

  const userIds = await fetchParticipatingManagers({ supabase, raceId: race.id });
  const eligible = [...new Set((userIds || []).filter(Boolean))];
  stats.eligible = eligible.length;

  const raceName = race.name ?? "your race";
  // #3310 comeback-buen: managere der får deres FØRSTE resultat her får en
  // varmere copy-variant på SAMME notifikationstype (ingen ny type). Forskellig
  // title/message kolliderer ikke med standard-raden i (type,title,message,
  // related_id)-dedup'en (24t, notifyUser).
  const firstTimers = await fetchFirstTimeManagers({ supabase, race, userIds: eligible });
  const narrative = await fetchRaceNarrative({ supabase, race });
  const topResults = await fetchTopResults({ supabase, race });
  const shielded = await fetchShielded({ supabase, raceId: race.id, userIds: eligible, reportError: captureException });
  for (const userId of eligible) {
    const isFirst = firstTimers.has(userId);
    const shield = shielded.has(userId);
    // #7085: "Your best: Rider (#2), Rider (#5)" — null => uændret copy.
    const topText = shield ? null : formatTopResults(topResults?.get(userId));
    // #3399: narrativ tilstand kræver BÅDE en rubrik OG et personligt resultat
    // for DENNE manager — delvis data (fx rubrik uden ranks) degraderer helt
    // til standard-copy i stedet for en halv/inkonsistent besked.
    const personalText = buildPersonalResultText(narrative?.ranksByUser?.get(userId));
    // #3493: rubrikken bruges KUN når den rent faktisk handler om modtagerens
    // egne ryttere — ellers degraderer vi ærligt til standard-copy i stedet
    // for at fortælle spilleren om en rival-rytters sejr i egen indbakke
    // (spillerreaktion på #3399, se isHeadlineAboutOwnRiders' doc-comment).
    const useNarrative = !shield && Boolean(narrative?.headlineText && personalText && isHeadlineAboutOwnRiders(narrative, userId));
    try {
      const res = await notify({
        supabase,
        userId,
        type: RACE_RESULT_TYPE,
        title: useNarrative
          ? narrative.headlineText
          : (isFirst ? "Your first race is in the books" : "Race result is in"),
        message: useNarrative
          ? (topText
              ? `${raceName} has been run. Your best: ${topText}.`
              : (isFirst
                  ? `${raceName} has been run. ${capitalize(personalText)}. See how your riders did.`
                  : `${raceName} has been run. ${capitalize(personalText)}.`))
          : (topText
              ? `${raceName} has been run. Your best: ${topText}.`
              : (isFirst
                  ? `${raceName} has been run. See how your riders did.`
                  : `${raceName} has been run. View the result.`)),
        relatedId: race.id,
        // #3399: narrativ tekst er dynamisk (rytternavne/ranks pr. løb) og har
        // intet i18n-katalog-opslag (samme EN-first-afgrænsning som
        // emailTemplates.js) — metadata.titleCode/messageCode UDELADES bevidst
        // her, så renderNotificationTitle/-Message (#666, frontend/src/pages/
        // NotificationsPage.jsx) falder tilbage til title/message direkte
        // (dokumenteret understøttet "legacy"-gren i notifyUser's JSDoc
        // ovenfor) i stedet for at vise en generisk kode-oversat streng.
        metadata: useNarrative
          ? { raceId: race.id, narrative: true }
          : {
              raceId: race.id,
              titleCode: isFirst ? "notif.firstRaceResult.title" : "notif.raceResult.title",
              titleParams: {},
              messageCode: topText
                ? (isFirst ? "notif.firstRaceResult.messageBest" : "notif.raceResult.messageBest")
                : (isFirst ? "notif.firstRaceResult.message" : "notif.raceResult.message"),
              messageParams: topText ? { race: raceName, riders: topText } : { race: raceName },
            },
      });
      if (res?.delivered) stats.delivered += 1;
      else if (res?.deduped) stats.deduped += 1;
    } catch (err) {
      // #2389 A2: var 100% stille — spillere mistede "dit løb er kørt"-beskeden
      // uden noget logspor overhovedet.
      stats.failed += 1;
      console.error(`  ❌ race-result-notifikation fejlede (race ${race?.id}):`, contractNoticeErrorMessage(err));
      captureException(err, { tags: { flow: "notifications", stage: "race-result" }, raceId: race?.id });
    }
  }
  return stats;
}

/**
 * Hent DISTINCT menneske-manager-user_ids der deltog i løbet, via
 * race_results -> riders -> teams (kun menneske-, ikke-frosne hold). Bruger
 * rytter-joinet (riders.team_id) som specificeret; FK-hints disambiguerer
 * riders' flere team-relationer. Standard-implementering; injicérbar i test.
 */
async function defaultFetchParticipatingManagers({ supabase, raceId }) {
  // #3331: large stage races produce 1000+ race_results rows (up to ~17k for
  // the biggest grand tours) — a naive unpaginated select here would silently
  // drop some human managers' "your race finished" notification. fetchAllRows
  // pages via .range(); .order("id") keeps pages stable.
  let data;
  try {
    data = await fetchAllRows(() => supabase
      .from("race_results")
      .select("rider:rider_id!inner(team:team_id!inner(user_id, is_ai, is_frozen))")
      .eq("race_id", raceId)
      .eq("rider.team.is_ai", false)
      .eq("rider.team.is_frozen", false)
      .order("id", { ascending: true }));
  } catch (error) {
    throw new Error(`Could not load participating managers for race ${raceId}: ${error.message}`, { cause: error });
  }
  return (data || []).map((row) => row.rider?.team?.user_id ?? null);
}

// #3624 trin 2: hvor mange hold-opslag der maa vaere i luften ad gangen.
const FIRST_TIME_LOOKUP_CONCURRENCY = 8;

// #3624 trin 2: har holdet mindst eet resultat fra et ANDET loeb? Et EXISTS-
// opslag (limit 1 via idx_race_results_team_id) i stedet for at hente hele
// holdets historik. Kaster ved DB-fejl; kalderen degraderer.
async function teamHasEarlierRaceResult({ supabase, teamId, raceId }) {
  const { data, error } = await supabase
    .from("race_results")
    .select("team_id")
    .eq("team_id", teamId)
    .neq("race_id", raceId)
    .limit(1);
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

// #3310 comeback-buen: hvilke af løbets deltagende managere fik her deres
// FØRSTE resultat? Første = holdets eneste race_results-løb er netop dette.
// Fejl (inkl. et supabase-stub uden .from, fx i tests der ikke bruger denne
// sti) degraderer til tomt sæt: alle får standard-copy, ingen notifikation
// tabes. Standard-implementering; injicérbar i test.
//
// #3624 trin 2: opslaget hentede tidligere ALLE historiske race_results for de
// deltagende hold (sidepaginering, titusinder af raekker pr. etapeloebs-
// afslutning og voksende hver dag i saesonen) bare for at svare ja/nej pr.
// hold — og det laa i den blokerende afviklingssti. Nu eet EXISTS-opslag pr.
// hold. Samme svar: et hold er veteran hvis det har mindst eet resultat fra
// et andet loeb.
export async function defaultFetchFirstTimeManagers({ supabase, race, userIds }) {
  if (!userIds?.length) return new Set();
  try {
    const { data: teams, error: teamsError } = await supabase
      .from("teams")
      .select("id, user_id")
      .in("user_id", userIds);
    if (teamsError) {
      // #2389 A2: var 100% stille — en fejlende first-timer-lookup degraderer
      // hele #3310-featurens varmere copy tavst til standard for alle, uden
      // noget logspor overhovedet.
      console.error(`  ❌ first-time-manager-lookup fejlede (teams, race ${race?.id}):`, teamsError?.message || teamsError);
      captureException(teamsError, { tags: { flow: "notifications", stage: "first-time-managers-teams" }, raceId: race?.id });
      return new Set();
    }
    if (!teams?.length) return new Set();
    // #3331-klassen (trunkering markerede veteraner som first-timer) kan ikke
    // opstaa her: hvert opslag svarer ja/nej med hoejst een raekke.
    const veteranTeamIds = new Set();
    try {
      for (let i = 0; i < teams.length; i += FIRST_TIME_LOOKUP_CONCURRENCY) {
        const chunk = teams.slice(i, i + FIRST_TIME_LOOKUP_CONCURRENCY);
        const answers = await Promise.all(chunk.map((t) =>
          teamHasEarlierRaceResult({ supabase, teamId: t.id, raceId: race.id })));
        chunk.forEach((t, j) => { if (answers[j]) veteranTeamIds.add(t.id); });
      }
    } catch (otherError) {
      console.error(`  ❌ first-time-manager-lookup fejlede (race_results, race ${race?.id}):`, otherError?.message || otherError);
      captureException(otherError, { tags: { flow: "notifications", stage: "first-time-managers-race-results" }, raceId: race?.id });
      return new Set();
    }
    return new Set(teams.filter((t) => !veteranTeamIds.has(t.id)).map((t) => t.user_id));
  } catch (err) {
    console.error(`  ❌ first-time-manager-lookup fejlede (race ${race?.id}):`, contractNoticeErrorMessage(err));
    captureException(err, { tags: { flow: "notifications", stage: "first-time-managers" }, raceId: race?.id });
    return new Set();
  }
}

// ─── #2524 · Watchlist-notifikation ved rytter-sletning/-udgang ───────────────
//
// PROBLEM (#2524): rider_watchlist har INGEN FK-cascade til riders (bevidst —
// en managers ønskeliste er en ren brugerfacing bekvemmelighed, ikke en
// spil-invariant), så en slettet rytter efterlod en orphaned watchlist-række.
// Frontend filtrerede den tavst væk (WatchlistPage.jsx, #1918) — rytteren
// forsvandt uden forklaring. #2456-oprydningen (usolgte ungdomsryttere) var
// den konkrete hændelse der eksponerede det: spillere måtte have det forklaret
// manuelt på Discord.
//
// ÉN delt funktion, kaldt fra ALLE kendte rytter-sletnings-stier (se
// callsites: auctionFinalization.deleteUnsoldYouthRider,
// aiTeamGenerator.deleteAiTeamById/removeAiTeams/clearAllAiTeams), så en
// fremtidig sletnings-sti (fx pension #2218) ikke kan glemme det — kald denne
// funktion umiddelbart EFTER en bekræftet rytter-DELETE, aldrig før (ellers
// notificeres/ryddes der for ryttere der reelt IKKE blev slettet, fx en
// TOCTOU-guard der rammer 0 rækker).
export const WATCHLIST_DEPARTED_TYPE = "watchlist_departed";

/**
 * Notificér enhver bruger der har en af `riders` på sin ønskeliste ("X has
 * left the game"), og ryd derefter deres rider_watchlist-rækker for netop de
 * ryttere. Kaldes med ryttere der ALLEREDE er bekræftet slettet fra `riders`
 * (caller leverer id+navn, da rytter-rækken typisk er væk på kald-tidspunktet).
 *
 * Idempotent/no-op for ryttere uden ønskeliste-rækker. Fejl pr. bruger isoleres
 * (samme mønster som resten af filen) — én fejlende notifikation stopper
 * hverken de øvrige eller selve oprydningen. `notify` injicérbar for test.
 *
 * @param {object} args
 * @param {object} args.supabase
 * @param {Array<{id:string, firstname?:string, lastname?:string}>} args.riders
 * @param {typeof notifyUser} [args.notify]
 * @returns {Promise<{riders:number, watchers:number, delivered:number, deduped:number, failed:number, cleared:number}>}
 */
export async function notifyAndClearWatchlistForRiders({ supabase, riders, notify = notifyUser }) {
  const stats = { riders: 0, watchers: 0, delivered: 0, deduped: 0, failed: 0, cleared: 0 };
  const list = (riders || []).filter((r) => r?.id);
  if (!list.length || !supabase?.from) return stats;
  stats.riders = list.length;

  const riderIds = list.map((r) => r.id);
  // #3030-klassen: riderIds er ubunden (AI-trim af en hel pulje ≈ 576 ryttere)
  // — rå .in() sprænger gateway-URL-grænsen (~16 KB). Chunket (ramte 26/7).
  const watchRows = [];
  for (let i = 0; i < riderIds.length; i += SUPABASE_IN_CHUNK_SIZE) {
    const chunk = riderIds.slice(i, i + SUPABASE_IN_CHUNK_SIZE);
    const { data, error } = await supabase
      .from("rider_watchlist")
      .select("id, user_id, rider_id")
      .in("rider_id", chunk);
    if (error) {
      throw new Error(`notifyAndClearWatchlistForRiders lookup: ${error.message}`);
    }
    watchRows.push(...(data || []));
  }

  const byRiderId = new Map(list.map((r) => [r.id, r]));
  for (const row of watchRows || []) {
    const rider = byRiderId.get(row.rider_id);
    if (!rider || !row.user_id) continue;
    stats.watchers += 1;
    const riderName = `${rider.firstname ?? ""} ${rider.lastname ?? ""}`.trim() || "Rider";
    try {
      const res = await notify({
        supabase,
        userId: row.user_id,
        type: WATCHLIST_DEPARTED_TYPE,
        title: "Rider has left the game",
        message: `${riderName} has left the game and was removed from your watchlist.`,
        relatedId: rider.id,
        metadata: {
          riderId: rider.id,
          titleCode: "notif.watchlistDeparted.title",
          titleParams: {},
          messageCode: "notif.watchlistDeparted.message",
          messageParams: { rider: riderName },
        },
      });
      if (res?.delivered) stats.delivered += 1;
      else if (res?.deduped) stats.deduped += 1;
    } catch (err) {
      // Samme A2-lære som contract-expiring/race-result: må ALDRIG være 100%
      // stille (#2389) — log + Sentry, isolér, fortsæt.
      stats.failed += 1;
      console.error(`  ❌ watchlist-departure-notifikation fejlede (rytter ${rider.id}):`, contractNoticeErrorMessage(err));
      captureException(err, { tags: { flow: "notifications", stage: "watchlist-departure" }, riderId: rider.id });
    }
  }

  // Samme URL-grænse gælder delete-filteret — chunket manuelt (#3030-klassen).
  for (let i = 0; i < riderIds.length; i += SUPABASE_IN_CHUNK_SIZE) {
    const chunk = riderIds.slice(i, i + SUPABASE_IN_CHUNK_SIZE);
    const { data: cleared, error: delErr } = await supabase
      .from("rider_watchlist")
      .delete()
      .in("rider_id", chunk)
      .select("id");
    if (delErr) {
      throw new Error(`notifyAndClearWatchlistForRiders cleanup: ${delErr.message}`);
    }
    stats.cleared += (cleared ?? []).length;
  }

  return stats;
}

// ─── #2523 · Per-etape-notifikation (undgår "der sker ikke noget" i etapeløb) ─

export const STAGE_RESULT_TYPE = "stage_result";

/**
 * #2523 · Indsæt in-app "din etape er kørt"-notifikationer til hver menneske-
 * manager der havde mindst én rytter med et 'stage'-resultat i DENNE etape.
 *
 * Problem: raceRunner.simulateStageByIndex notificerer historisk KUN på
 * final-etapen (#1952), så spillere oplevede 2+ dages stilhed under et
 * etapeløb (@smukkethomsen, #2523). Denne funktion suppleres per etape —
 * final-etapens samlede klassements-notifikation (emitRaceResultNotifications)
 * består uændret; raceRunner kalder KUN denne funktion for ikke-final-etaper
 * (se simulateStageByIndex's mellem-etape-gren) for at undgå dobbelt-besked.
 *
 * Manager uden ryttere i DENNE etape (fx eneste rytter DNF'et tidligere) har
 * ingen 'stage'-række og optræder derfor slet ikke i fetchStageParticipants'
 * resultat — ingen fejl, ingen tom/misvisende notifikation.
 *
 * Bedste resultat pr. manager: har et hold flere ryttere i etapen, vises
 * rytteren med LAVEST rank (bedste placering) — samme "bedste-rytter"-logik
 * spillere kender fra resultatsider.
 *
 * Idempotens: notifyUser dedup'er på (type, title, message, related_id) inden
 * for 24t — message bærer etape-nummer + rytternavn + placering, så to
 * forskellige etaper for samme løb aldrig kolliderer. `notify` +
 * `fetchStageParticipants` er injicerbare for test.
 */
export async function emitStageResultNotifications({
  supabase,
  race,
  stageNumber,
  totalStages,
  notify = notifyUser,
  fetchStageParticipants = defaultFetchStageParticipants,
  // #3399: narrativ rubrik for DENNE etape + pr.-manager ranks. Ærlig
  // degradering til standard-copy for gamle/PCM-løb eller v3-slukkede etaper.
  fetchStageNarrative = buildStageResultNarrative,
  // #7859: samme skjold som emitRaceResultNotifications; en aabnet etape er ikke skjult.
  fetchShielded = fetchShieldedRecipients,
}) {
  const stats = { eligible: 0, delivered: 0, deduped: 0, failed: 0 };
  if (!race?.id || !stageNumber) return stats;

  const rows = await fetchStageParticipants({ supabase, raceId: race.id, stageNumber });
  const bestByManager = new Map();
  // #3399: ALLE ranks pr. manager (ikke kun den bedste) til det personlige
  // resultat ("you placed 2nd and 5th") — et hold kan have flere ryttere i
  // samme etape.
  const ranksByManager = new Map();
  for (const row of rows || []) {
    if (!row?.userId) continue;
    const existing = bestByManager.get(row.userId);
    if (!existing || (row.rank != null && (existing.rank == null || row.rank < existing.rank))) {
      bestByManager.set(row.userId, row);
    }
    if (row.rank != null) {
      if (!ranksByManager.has(row.userId)) ranksByManager.set(row.userId, []);
      ranksByManager.get(row.userId).push(row.rank);
    }
  }
  stats.eligible = bestByManager.size;

  const raceName = race.name ?? "your race";
  const narrative = await fetchStageNarrative({ supabase, race, stageNumber });
  const shielded = await fetchShielded({ supabase, raceId: race.id, userIds: bestByManager.keys(), stageNumber, reportError: captureException });
  for (const [userId, best] of bestByManager) {
    // #7859: med skjoldet "Stage N of X is done." uden rytter og placering.
    const shield = shielded.has(userId);
    const riderName = shield ? null : best.riderName ?? "your rider";
    const position = shield ? null : best.rank ?? null;
    const personalText = buildPersonalResultText(ranksByManager.get(userId));
    // #3493: samme relevans-guard som emitRaceResultNotifications ovenfor.
    const useNarrative = !shield && Boolean(narrative?.headlineText && personalText && isHeadlineAboutOwnRiders(narrative, userId));
    try {
      const res = await notify({
        supabase,
        userId,
        type: STAGE_RESULT_TYPE,
        title: useNarrative ? narrative.headlineText : "Stage result is in",
        message: useNarrative
          ? `Stage ${stageNumber} of ${raceName}. ${capitalize(personalText)}.`
          : (position != null
              ? `Stage ${stageNumber} of ${raceName} is done. Your best: ${riderName}, position ${position}.`
              : `Stage ${stageNumber} of ${raceName} is done.`),
        relatedId: race.id,
        // #3399: samme begrundelse som emitRaceResultNotifications ovenfor —
        // narrativ tekst udelader bevidst titleCode/messageCode (ingen
        // i18n-katalog for dynamisk rytter-/rubrik-tekst), så frontend falder
        // tilbage til title/message direkte i stedet for en generisk kode.
        metadata: useNarrative
          ? { raceId: race.id, stageNumber, totalStages: totalStages ?? null, narrative: true }
          : {
              raceId: race.id,
              stageNumber,
              totalStages: totalStages ?? null,
              titleCode: "notif.stageResult.title",
              titleParams: {},
              messageCode: position != null ? "notif.stageResult.message" : "notif.stageResult.messageNoResult",
              messageParams: { stage: stageNumber, race: raceName, rider: riderName, position },
            },
      });
      if (res?.delivered) stats.delivered += 1;
      else if (res?.deduped) stats.deduped += 1;
    } catch (err) {
      stats.failed += 1;
      console.error(`  ❌ stage-result-notifikation fejlede (race ${race?.id}, etape ${stageNumber}):`, contractNoticeErrorMessage(err));
      captureException(err, { tags: { flow: "notifications", stage: "stage-result" }, raceId: race?.id, stageNumber });
    }
  }
  return stats;
}

/**
 * Hent 'stage'-resultatrækker for DENNE etape, kun for menneske-, ikke-frosne
 * hold. race_results.team_id peger direkte på teams (ingen riders-mellemled
 * nødvendigt, jf. makeResultRowPushers i raceRunner.js). Standard-
 * implementering; injicérbar i test.
 */
async function defaultFetchStageParticipants({ supabase, raceId, stageNumber }) {
  // pagination-safe: one (race_id, stage_number, result_type="stage") slice is
  // bounded by that race's field size — verified max 192 rows repo-wide
  // (#3331 audit, 2026-08-05), well under the 1000-row PostgREST cap.
  const { data, error } = await supabase
    .from("race_results")
    .select("rank, rider_name, team:team_id!inner(user_id, is_ai, is_frozen)")
    .eq("race_id", raceId)
    .eq("stage_number", stageNumber)
    .eq("result_type", "stage")
    .eq("team.is_ai", false)
    .eq("team.is_frozen", false);
  if (error) {
    throw new Error(`Could not load stage participants for race ${raceId} stage ${stageNumber}: ${error.message}`);
  }
  return (data || []).map((row) => ({
    userId: row.team?.user_id ?? null,
    rank: row.rank ?? null,
    riderName: row.rider_name ?? null,
  }));
}

// ─── #2945 · Scouting-rapport klar-notifikation ───────────────────────────
//
// PROBLEM (#2945): scout_assignments modner ad to stier — lazy-finalisering
// ved visning (#2644, scoutAssignmentService.getScoutState → ~30 min for
// 'target') og den natlige sweep (scoutSweep.js: backstop for 'target', eneste
// sti for 'mission') — men ingen af dem fortalte spilleren at rapporten var
// klar. Man skulle selv huske at åbne /scouting igen (spiller-ønske, #2945).
//
// ÉN delt notifikationstype dækker begge scout_assignments-kinds, så frontend
// kun har ét TYPE_CONFIG-opslag (NotificationsPage.jsx): 'target' sætter
// metadata.riderId og deep-linker (via den EKSISTERENDE #1486-riderId-regel)
// direkte til rytterprofilens Scouting-fane; 'mission' har intet riderId og
// falder tilbage til config.link = /scouting (ShortlistFeed).
//
// Idempotens: related_id = assignment.id. Hver assignment fuldføres netop ÉN
// gang (claim-first UPDATE i scoutTargetMaturation.js's lazy-sti, team-dags-
// mutex i scoutSweep.js), så related_id alene garanterer unikhed pr. rapport
// — notifyUser/notifyTeamOwner's (type,title,message,related_id) 24t-dedup
// (#666) er dermed et rent defensivt andet lag, testet eksplicit nedenfor.
export const SCOUT_REPORT_READY_TYPE = "scout_report_ready";

/**
 * Hent rytternavn til target-besked-teksten. scout_assignments-rækken bærer
 * kun rider_id, ikke navn. Standard-implementering; injicérbar i test.
 */
async function defaultFetchScoutRiderName({ supabase, riderId }) {
  if (!riderId) return null;
  const { data, error } = await supabase
    .from("riders")
    .select("firstname, lastname")
    .eq("id", riderId)
    .maybeSingle();
  if (error || !data) return null;
  return `${data.firstname ?? ""} ${data.lastname ?? ""}`.trim() || null;
}

/**
 * #2945 · Byg payloaden for "din scouting-rapport er klar"-notifikationen for
 * én fuldført scout_assignments-række. Dækker begge kinds:
 *   target  — enkelt-rytter-undersøgelse, riderName forventes leveret af kalderen.
 *   mission — shortlist-mission, ingen enkelt-rytter at linke til.
 */
export function buildScoutReportReadyNotification({ assignment, riderName }) {
  if (assignment.kind === "target") {
    const level = assignment.target_level ?? assignment.result?.level ?? null;
    const name = riderName || "the rider";
    return {
      type: SCOUT_REPORT_READY_TYPE,
      title: "Scouting report ready",
      message: level != null
        ? `Your level ${level} investigation of ${name} is ready. View the report.`
        : `Your investigation of ${name} is ready. View the report.`,
      relatedId: assignment.id,
      metadata: {
        riderId: assignment.rider_id ?? null,
        kind: "target",
        level,
        titleCode: "notif.scoutReportReady.target.title",
        titleParams: {},
        messageCode: "notif.scoutReportReady.target.message",
        messageParams: { rider: name, level },
      },
    };
  }

  const shortlistCount = assignment.result?.shortlist?.length ?? 0;
  // #6138: kunne synlighedsopslaget ikke køres, kender vi ikke det antal
  // rapporten viser. Så nævnes intet antal (aldrig det ufiltrerede tal).
  if (assignment.shortlistCountUnavailable === true && shortlistCount > 0) {
    return {
      type: SCOUT_REPORT_READY_TYPE,
      title: "Scouting mission ready",
      message: "Your scouting mission is ready. View the shortlist.",
      relatedId: assignment.id,
      metadata: {
        kind: "mission",
        shortlistCount: null,
        titleCode: "notif.scoutReportReady.mission.title",
        titleParams: {},
        messageCode: "notif.scoutReportReady.mission.messageNoCount",
        messageParams: {},
      },
    };
  }
  return {
    type: SCOUT_REPORT_READY_TYPE,
    // #6551: tom shortlist = spejderen fandt reelt ingen inden for kriterierne.
    // Ingen "klar"-titel (der er ingen rapport at se) og ingen refusion
    // (spejderen har gjort arbejdet), kun en ærlig besked.
    title: shortlistCount > 0 ? "Scouting mission ready" : "Scouting mission: no matches",
    message: shortlistCount > 0
      ? `Your scouting mission found ${shortlistCount} rider${shortlistCount === 1 ? "" : "s"}. View the shortlist.`
      : "Your scout searched but found no riders matching your criteria.",
    relatedId: assignment.id,
    metadata: {
      kind: "mission",
      shortlistCount,
      titleCode: shortlistCount > 0 ? "notif.scoutReportReady.mission.title" : "notif.scoutReportReady.mission.titleEmpty",
      titleParams: {},
      // Single/multi/empty-varianter valgt server-side (samme mønster som
      // tx.squadFineSingle/-Multi) i stedet for ICU-plural — {count}-parametret
      // gennemgår formatBackendParams' RAW_KEYS-stringifikation (frontend/src/lib/
      // backendMessage.js), som ikke er et sikkert input til {count, plural, ...}.
      messageCode: shortlistCount === 0
        ? "notif.scoutReportReady.mission.messageEmpty"
        : shortlistCount === 1
          ? "notif.scoutReportReady.mission.messageSingle"
          : "notif.scoutReportReady.mission.messageMulti",
      messageParams: { count: shortlistCount },
    },
  };
}

/**
 * #2945 · Notificér holdejeren om en netop fuldført scout_assignments-række.
 * Kaldes EFTER assignment-status allerede er sat til 'completed' (alle
 * modnings-stier: scoutTargetMaturation.js's lazy+sweep-completion,
 * scoutMissionMaturation.js's claimAndCompleteMission, #3997) — en notifikationsfejl må derfor
 * ALDRIG kunne vælte selve rapport-fuldførelsen. Samme A2-lære som resten af
 * filen (#2389): isolér, log, Sentry, fortsæt (returnér et fejl-resultat i
 * stedet for at kaste).
 *
 * `notify` + `fetchRiderName` er injicérbare for test.
 */
export async function notifyScoutReportReady({
  supabase,
  assignment,
  notify = notifyTeamOwner,
  fetchRiderName = defaultFetchScoutRiderName,
  now = new Date(),
}) {
  if (!assignment?.id || !assignment?.team_id) {
    return { delivered: false, deduped: false, reason: "missing_assignment" };
  }
  try {
    const riderName = assignment.kind === "target"
      ? await fetchRiderName({ supabase, riderId: assignment.rider_id })
      : null;
    const payload = buildScoutReportReadyNotification({ assignment, riderName });
    return await notify({ supabase, teamId: assignment.team_id, now, ...payload });
  } catch (err) {
    console.error(`  ❌ scout-report-ready-notifikation fejlede (assignment ${assignment?.id}):`, contractNoticeErrorMessage(err));
    captureException(err, { tags: { flow: "notifications", stage: "scout-report-ready" }, assignmentId: assignment?.id });
    return { delivered: false, deduped: false, reason: "error" };
  }
}

// ─── Gab 2 (docs/audits/2026-08-03-product-gap-review.md, #2822) · Velkomst-
// notifikation ved holdoprettelse ──────────────────────────────────────────
//
// PROBLEM: en ny konto havde INGEN notifikation før det første tilfældige
// event (bud/overbudt/løb/board) ramte den — for konti oprettet mellem to
// events kan det være dage, og nogle forlader spillet før noget som helst
// trigger'er. Rod-årsags-analyse mod prod (ghwvkxzhsbbltzfnuhhz, 4/8) af
// "13% af aktive brugere har 0 notifikationer" (23/7-målingen) fandt INGEN
// dæknings-/RLS-/opt-in-bug i den eksisterende trigger-kæde: hvert aktivt
// hold der reelt har budt/vundet/tabt HAR fået sine notifikationer (fx et
// hold med 120 bud og 52 bud på to andre konti krydsverificeret mod
// notifications.related_id — auction_outbid/auction_won lander korrekt for
// ALLE andre bydere på samme auktioner). Nul-tilfældene i det aktuelle
// snapshot var enten (a) et hold der aldrig blev oprettet (9/14 undersøgte
// nul-konti havde ingen teams-række, nogle en måned gamle) eller (b) egen
// sletning via NotificationsPage's "slet læste"/enkelt-sletning (RLS-policy
// "Users can delete own notifications" tillader det, ingen backend-oprydning
// findes — et bevidst brugervalg, ikke en fejl).
//
// FIX (fremadrettet, ingen backfill): giv hvert NYT hold én garanteret
// notifikation ved oprettelse, så indbakken aldrig er strukturelt tom fra dag
// 1 — uafhængigt af om et auktions-/løbs-/board-event tilfældigvis rammer
// tidligt. Afsendes fra backend/routes/api.js (PUT /api/teams/my,
// result.created === true) — IKKE herfra, for at holde
// teamProfileEngine.upsertOwnTeamProfile fri for notifikations-ansvar (samme
// adskillelse som #679-attribution og #3132-identity-event, som også
// afsendes fra route-handleren, fire-and-forget, må ALDRIG blokere signup).
export const WELCOME_TYPE = "welcome";

/**
 * Byg payloaden for velkomst-notifikationen. Ingen related_id (ikke knyttet
 * til nogen specifik entitet) og ingen dedup-risiko i praksis (én pr. konto,
 * afsendt præcis når holdet oprettes — men notifyUser's almindelige
 * type+title+message-dedup gælder stadig som defensivt andet lag).
 */
export function buildWelcomeNotification() {
  return {
    type: WELCOME_TYPE,
    title: "Welcome to Cycling Zone",
    message: "Your team is ready. Bid in the auction house to strengthen your squad.",
    relatedId: null,
    metadata: {
      titleCode: "notif.welcome.title",
      titleParams: {},
      messageCode: "notif.welcome.message",
      messageParams: {},
    },
  };
}

// ─── #3334 · Chefscout-skift-notifikation ─────────────────────────────────
//
// PROBLEM (#3334, @nosyara. Discord-sag 4/8): en spiller skiftede chefscout
// (fyrede + genansatte en anden), og næste gang hun åbnede en ungdomsrytters
// scoutingrapport var loft-båndet omskrevet — INGEN besked forklarede at det
// var scout-skiftet (præcisionen/gulvet, jf. scoutHalfWidth) der flyttede
// tallene, ikke rytteren selv. Hun troede rytteren var blevet dårligere og
// ændrede hans træning for at "rette" et fald der aldrig skete.
//
// Afsendes fra facilityService.hireStaff() NÅR role==='scouting' OG holdet
// har fyret en tidligere scouting-staff før (loadFiredStaffNames.size > 0) —
// dvs. dette er et SKIFTE, ikke holdets første nogensinde ansatte spejder
// (en helt ny scout har ingen eksisterende rapporter at genberegne).
export const SCOUT_CHANGED_TYPE = "scout_changed";

/**
 * #3334 · Byg payloaden for "din scout er skiftet, rapporter genberegnes"-
 * notifikationen. Eksplicit på det centrale punkt: rytternes FAKTISKE evner
 * er uændrede — kun præcisionen på det viste loft-bånd er anderledes.
 */
export function buildScoutChangedNotification({ scoutName, scoutTier }) {
  const name = scoutName || "Your new scout";
  return {
    type: SCOUT_CHANGED_TYPE,
    title: "New scout, reports recalculated",
    message: scoutTier != null
      ? `${name} (tier ${scoutTier}) is now assessing your riders. Existing scouting reports are recalculated to match their precision — your riders' actual abilities have not changed.`
      : `${name} is now assessing your riders. Existing scouting reports are recalculated to match their precision — your riders' actual abilities have not changed.`,
    relatedId: null,
    metadata: {
      scoutName: name,
      scoutTier: scoutTier ?? null,
      titleCode: "notif.scoutChanged.title",
      titleParams: {},
      messageCode: "notif.scoutChanged.message",
      messageParams: { scoutName: name, scoutTier: scoutTier ?? null },
    },
  };
}

/**
 * #3334 · Notificér holdejeren om et netop gennemført chefscout-SKIFTE (ikke
 * første-gangs-ansættelse). Kaldes EFTER team_staff-insert er bekræftet
 * (facilityService.hireStaff) — en notifikationsfejl må ALDRIG kunne vælte
 * selve ansættelsen (samme A2-isolerings-mønster som resten af filen, #2389).
 * `notify` injicérbar for test.
 */
export async function notifyScoutChanged({
  supabase, teamId, scoutName, scoutTier, notify = notifyTeamOwner, now = new Date(),
}) {
  if (!teamId) return { delivered: false, deduped: false, reason: "missing_team" };
  try {
    const payload = buildScoutChangedNotification({ scoutName, scoutTier });
    return await notify({ supabase, teamId, now, ...payload });
  } catch (err) {
    console.error(`  ❌ scout-changed-notifikation fejlede (hold ${teamId}):`, contractNoticeErrorMessage(err));
    captureException(err, { tags: { flow: "notifications", stage: "scout-changed" }, teamId });
    return { delivered: false, deduped: false, reason: "error" };
  }
}

// #4118/#3517 (Forum L1 "puls") ───────────────────────────────────────────

export const FORUM_THREAD_REPLY_TYPE = "forum_thread_reply";

export function buildForumThreadReplyNotification({ postId, postTitle, replyCount }) {
  const count = Math.max(1, replyCount || 1);
  const title = count > 1 ? `${count} new replies` : "New reply to your thread";
  const message = postTitle
    ? `${count > 1 ? `${count} new replies` : "A new reply"} on "${postTitle}"`
    : (count > 1 ? `${count} new replies to your thread` : "Someone replied to your thread");
  return {
    type: FORUM_THREAD_REPLY_TYPE,
    title,
    message,
    relatedId: postId,
    metadata: {
      postId,
      postTitle: postTitle || null,
      replyCount: count,
      // #666: ÉN kode pr. felt, ICU-plural (count) håndteret i i18next-icu —
      // samme mønster som forum.json's "list.replies", ikke separate
      // title/titlePlural-koder.
      titleCode: "notif.forumThreadReply.title",
      titleParams: { count },
      messageCode: postTitle ? "notif.forumThreadReply.messageWithTitle" : "notif.forumThreadReply.message",
      messageParams: { count, postTitle: postTitle || "" },
    },
  };
}

/**
 * #3517 · Notificér trådejeren når en ANDEN bruger svarer på tråden — aldrig
 * ved brugerens eget svar (håndhæves her, ikke kun ved kaldestedet, så en
 * fremtidig kalder ikke kan glemme tjekket). Kaldes fra
 * POST /api/forum/posts/:id/replies EFTER selve svaret er gemt — en fejlet
 * notifikation må ALDRIG vælte selve svaret (samme A2-isolerings-mønster som
 * resten af filen).
 *
 * DEDUPE (#3517-krav): findes der allerede en ULÆST forum_thread_reply-
 * notifikation for samme (bruger, tråd), OPDATERES den (title/message/
 * metadata.replyCount tæller op, created_at bumpes så den forbliver øverst i
 * "Mine") i stedet for at indsætte en ny — en tråd med 20 svar giver derfor
 * ALDRIG 20 notifikationer, kun ÉN der tæller op. En ny notifikation
 * oprettes kun når ingen ulæst findes (eller den forrige er markeret læst).
 */
export async function notifyForumThreadReply({
  supabase, threadOwnerUserId, replierUserId, postId, postTitle, now = new Date(),
}) {
  if (!threadOwnerUserId || !postId) return { delivered: false, deduped: false, reason: "missing_target" };
  if (threadOwnerUserId === replierUserId) return { delivered: false, deduped: false, reason: "own_reply" };

  try {
    const { data: existingRows, error: findError } = await supabase
      .from("notifications")
      .select("id, metadata")
      .eq("user_id", threadOwnerUserId)
      .eq("type", FORUM_THREAD_REPLY_TYPE)
      .eq("related_id", postId)
      .eq("is_read", false)
      .order("created_at", { ascending: false })
      .limit(1);
    if (findError) throw findError;

    const existing = existingRows?.[0] || null;
    const replyCount = (existing?.metadata?.replyCount ?? 0) + 1;
    const payload = buildForumThreadReplyNotification({ postId, postTitle, replyCount });

    if (existing) {
      const { error: updateError } = await supabase
        .from("notifications")
        .update({
          title: payload.title,
          message: payload.message,
          metadata: payload.metadata,
          created_at: now.toISOString(),
        })
        .eq("id", existing.id);
      if (updateError) throw updateError;
      return { delivered: true, deduped: true, id: existing.id, replyCount };
    }

    const { data: inserted, error: insertError } = await supabase
      .from("notifications")
      .insert({
        user_id: threadOwnerUserId,
        type: payload.type,
        title: payload.title,
        message: payload.message,
        related_id: payload.relatedId,
        metadata: payload.metadata,
        is_read: false,
        created_at: now.toISOString(),
      })
      .select("id")
      .single();
    if (insertError) throw insertError;
    return { delivered: true, deduped: false, id: inserted?.id, replyCount };
  } catch (err) {
    // postId må ALDRIG stå i format-string-positionen: et id som "%s" ville
    // ellers sluge err-argumentet og skjule den faktiske fejl (CodeQL #188).
    console.error("  ❌ forum-thread-reply-notifikation fejlede (post %s):", postId, contractNoticeErrorMessage(err));
    captureException(err, { tags: { flow: "notifications", stage: "forum-thread-reply" }, postId });
    return { delivered: false, deduped: false, reason: "error" };
  }
}

// #3200 (DM v1) ────────────────────────────────────────────────────────────

export const DIRECT_MESSAGE_TYPE = "dm_message";

export function buildDirectMessageNotification({ conversationId, senderName, messageCount }) {
  const count = Math.max(1, messageCount || 1);
  // Fallback-navnet er ENGELSK og bruges kun i den lagrede title/message, som er
  // backendens pre-i18n kopi. Det må IKKE sendes videre som `senderName`-parameter:
  // så ville en dansk klient rendere "Another manager har skrevet til dig" — en
  // i18n-læk af præcis den klasse #1068 beskriver. Mangler navnet, vælges en
  // EGEN messageCode i stedet, så oversættelsen selv formulerer fallbacken
  // (CodeRabbit 8/9). Samme greb som buildForumThreadReplyNotification.
  const hasName = Boolean(senderName);
  const name = senderName || "Another manager";
  const title = count > 1 ? `${count} new messages` : "New message";
  const message = count > 1
    ? `${count} new messages from ${name}`
    : `${name} sent you a message`;
  return {
    type: DIRECT_MESSAGE_TYPE,
    title,
    message,
    relatedId: conversationId,
    metadata: {
      conversationId,
      senderName: name,
      messageCount: count,
      // #666: ÉN kode pr. felt med ICU-plural (count), ikke separate
      // title/titlePlural-koder — samme mønster som forum_thread_reply.
      titleCode: "notif.directMessage.title",
      titleParams: { count },
      messageCode: hasName
        ? "notif.directMessage.message"
        : "notif.directMessage.messageUnknownSender",
      messageParams: hasName ? { count, senderName } : { count },
    },
  };
}

/**
 * #3200 · Notificér modtageren om en ny direkte besked.
 *
 * Kaldes fra sendDirectMessage EFTER beskeden er gemt, og KUN når modtageren
 * ikke har blokeret afsenderen — blok-tjekket ligger i directMessages.js, så
 * en blokeret afsender aldrig kan udløse et livstegn hos den der blokerede.
 * En fejlet notifikation må ALDRIG vælte selve beskeden (samme A2-isolerings-
 * mønster som resten af filen).
 *
 * DEDUPE pr. (bruger, samtale): findes der allerede en ULÆST dm_message-
 * notifikation for samme samtale, opdateres den ("N new messages") og
 * created_at bumpes. En samtale med 20 beskeder giver ÉN notifikation, ikke 20
 * — samme regel som forum_thread_reply (#3517).
 */
export async function notifyDirectMessage({
  supabase, recipientUserId, senderUserId, senderName = null, conversationId, now = new Date(),
}) {
  if (!recipientUserId || !conversationId) return { delivered: false, deduped: false, reason: "missing_target" };
  if (recipientUserId === senderUserId) return { delivered: false, deduped: false, reason: "own_message" };

  try {
    const { data: existingRows, error: findError } = await supabase
      .from("notifications")
      .select("id, metadata")
      .eq("user_id", recipientUserId)
      .eq("type", DIRECT_MESSAGE_TYPE)
      .eq("related_id", conversationId)
      .eq("is_read", false)
      .order("created_at", { ascending: false })
      .limit(1);
    if (findError) throw findError;

    const existing = existingRows?.[0] || null;
    const messageCount = (existing?.metadata?.messageCount ?? 0) + 1;
    const resolvedName = senderName || existing?.metadata?.senderName || null;
    const payload = buildDirectMessageNotification({ conversationId, senderName: resolvedName, messageCount });

    if (existing) {
      const { error: updateError } = await supabase
        .from("notifications")
        .update({
          title: payload.title,
          message: payload.message,
          metadata: payload.metadata,
          created_at: now.toISOString(),
        })
        .eq("id", existing.id);
      if (updateError) throw updateError;
      return { delivered: true, deduped: true, id: existing.id, messageCount };
    }

    const { data: inserted, error: insertError } = await supabase
      .from("notifications")
      .insert({
        user_id: recipientUserId,
        type: payload.type,
        title: payload.title,
        message: payload.message,
        related_id: payload.relatedId,
        metadata: payload.metadata,
        is_read: false,
        created_at: now.toISOString(),
      })
      .select("id")
      .single();
    if (insertError) throw insertError;
    return { delivered: true, deduped: false, id: inserted?.id, messageCount };
  } catch (err) {
    // conversationId må ALDRIG stå i format-string-positionen (CodeQL #188).
    console.error("  ❌ dm-notifikation fejlede (samtale %s):", conversationId, contractNoticeErrorMessage(err));
    captureException(err, { tags: { flow: "notifications", stage: "dm-message" }, conversationId });
    return { delivered: false, deduped: false, reason: "error" };
  }
}


// #5011 (ejer-direktiv 3/9, #4751) — @-tag af en manager ────────────────────

export const FORUM_MENTION_TYPE = "forum_mention";

/** Hvor mange eksisterende mention-rækker der scannes for dubletter pr. tråd. */
const MENTION_DEDUPE_SCAN_LIMIT = 50;

/**
 * Kilde-id for dedupe: præcis det INDLÆG tagget stod i (opslaget selv, eller
 * ét bestemt svar) — ikke tråden. Trådnøglen ville betyde at manager nr. to
 * der tagger dig i samme tråd aldrig nåede frem.
 */
function mentionSourceKey({ postId, replyId }) {
  return replyId ? `reply:${replyId}` : `post:${postId}`;
}

export function buildForumMentionNotification({ postId, postTitle, replyId = null, authorName = null }) {
  const author = authorName || "Someone";
  // #4734: fallback-teksten UDLEDES af nøglen — den må aldrig være en parallel
  // håndskrevet streng (det var netop den drift #4734 lukkede).
  const keyed = buildKeyedNotification({
    titleCode: "notif.forumMention.title",
    messageCode: postTitle ? "notif.forumMention.messageWithTitle" : "notif.forumMention.message",
    messageParams: { author, postTitle: postTitle || "" },
    metadata: {
      postId,
      postTitle: postTitle || null,
      replyId: replyId || null,
      sourceKey: mentionSourceKey({ postId, replyId }),
      authorName: authorName || null,
    },
  });
  return {
    type: FORUM_MENTION_TYPE,
    title: keyed.title,
    message: keyed.message,
    // related_id er trådens id — notificationLink.js bygger dybdelinket og
    // hægter #reply-<id> på fra metadata, samme mønster som forum_thread_reply.
    relatedId: postId,
    metadata: keyed.metadata,
  };
}

/**
 * #5011 · Notificér ÉN tagget manager. Kaldes efter at indlægget er gemt — en
 * fejlet notifikation må ALDRIG vælte opslaget/svaret (samme A2-isolerings-
 * mønster som resten af filen).
 *
 * DEDUPE: højst ÉN notifikation pr. (bruger, indlæg). Findes der allerede en
 * forum_mention med samme metadata.sourceKey — læst eller ulæst — sker der
 * intet. Det er også svaret på "ingen ny notifikation ved redigering": en
 * fremtidig redigerings-route kan kalde herind igen uden at spamme.
 * Dubletjekket sker i JS over et bounded udtræk frem for et jsonb-filter,
 * så det opfører sig ens mod PostgREST og mod test-fakes.
 */
export async function notifyForumMention({
  supabase, mentionedUserId, authorUserId, postId, postTitle = null, replyId = null, authorName = null,
  now = new Date(),
}) {
  if (!mentionedUserId || !postId) return { delivered: false, deduped: false, reason: "missing_target" };
  // Selv-tag håndhæves HER og ikke kun ved kaldestedet, så en fremtidig
  // kalder ikke kan glemme det (samme forsigtighed som notifyForumThreadReply).
  if (mentionedUserId === authorUserId) return { delivered: false, deduped: false, reason: "own_mention" };

  const sourceKey = mentionSourceKey({ postId, replyId });
  try {
    const { data: existingRows, error: findError } = await supabase
      .from("notifications")
      .select("id, metadata")
      .eq("user_id", mentionedUserId)
      .eq("type", FORUM_MENTION_TYPE)
      .eq("related_id", postId)
      .order("created_at", { ascending: false })
      .limit(MENTION_DEDUPE_SCAN_LIMIT);
    if (findError) throw findError;
    if ((existingRows || []).some((row) => row?.metadata?.sourceKey === sourceKey)) {
      return { delivered: false, deduped: true, reason: "already_notified" };
    }

    const payload = buildForumMentionNotification({ postId, postTitle, replyId, authorName });
    const { data: inserted, error: insertError } = await supabase
      .from("notifications")
      .insert({
        user_id: mentionedUserId,
        type: payload.type,
        title: payload.title,
        message: payload.message,
        related_id: payload.relatedId,
        metadata: payload.metadata,
        is_read: false,
        created_at: now.toISOString(),
      })
      .select("id")
      .single();
    if (insertError) throw insertError;
    return { delivered: true, deduped: false, id: inserted?.id };
  } catch (err) {
    // postId må ALDRIG stå i format-string-positionen (CodeQL #188).
    console.error("  ❌ forum-mention-notifikation fejlede (post %s):", postId, contractNoticeErrorMessage(err));
    captureException(err, { tags: { flow: "notifications", stage: "forum-mention" }, postId });
    return { delivered: false, deduped: false, reason: "error" };
  }
}

/**
 * #5011 · Find @-tags i et netop gemt forum-indlæg og notificér dem alle.
 * Ét sted, kaldt fra både POST /forum/posts og POST /forum/posts/:id/replies,
 * så de to veje aldrig kan komme til at matche forskelligt.
 *
 * `managers` kan injiceres i test; ellers hentes den taggbare liste her.
 * Hele funktionen er best-effort: den kaster aldrig videre til routen.
 */
export async function notifyForumMentions({
  supabase, text, authorUserId, postId, postTitle = null, replyId = null, authorName = null,
  managers = null, now = new Date(),
}) {
  if (!postId || typeof text !== "string" || !text.includes("@")) {
    return { delivered: 0, targets: [] };
  }
  try {
    const directory = managers ?? await loadMentionableManagers({ supabase });
    const targets = uniqueMentionTargets(findForumMentions(text, directory), { excludeUserId: authorUserId });
    if (targets.length === 0) return { delivered: 0, targets: [] };

    let delivered = 0;
    for (const target of targets) {
      const result = await notifyForumMention({
        supabase,
        mentionedUserId: target.userId,
        authorUserId,
        postId,
        postTitle,
        replyId,
        authorName,
        now,
      });
      if (result.delivered) delivered += 1;
    }
    return { delivered, targets };
  } catch (err) {
    // "scan", ikke "udtræk": i18n-leak-guarden (#1068) tæller enhver linje med
    // æ/ø/å i en streng sammen med `message` som et dansk API-svar.
    console.error("  ❌ forum-mention-scan fejlede (post %s):", postId, contractNoticeErrorMessage(err));
    captureException(err, { tags: { flow: "notifications", stage: "forum-mention-scan" }, postId });
    return { delivered: 0, targets: [], reason: "error" };
  }
}
