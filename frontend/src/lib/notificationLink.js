// #3496/#3491: notification-klik skal føre til BESLUTNINGEN/det relevante
// underliggende indhold — ikke altid bare den generiske rytterprofil, blot
// fordi metadata bærer en riderId (#1486-reglen nedenfor). Ren funktion, uden
// DOM-afhængighed (samme udtræknings-mønster som lib/groupNotifications.js),
// så den kan testes direkte med node --test og importeres af
// NotificationsPage.jsx's click-handler.
//
// #3496: tilbuds-/modbuds-/byttehandels-notifikationer bar ALLEREDE
// TYPE_CONFIG.link="/transfers" (hvor "modtaget"-fanen viser selve
// beslutningen + et rytterkort med hvem/hvad/pris — #3496 punkt 1+2), men
// #1486-reglen overstyrede dette til /riders/:riderId, hver gang backend
// (transferNotifications.js's withRider-helper) også satte metadata.riderId
// — hvilket den gør for ALLE disse typer. Spilleren landede altså på
// rytterprofilen i stedet for "gør noget"-siden, præcis som rapporteret i
// #3496's Discord-tråd.
const TRANSFER_DECISION_TYPES = new Set([
  "transfer_offer_received",
  "transfer_offer_accepted",
  "transfer_offer_rejected",
  "transfer_offer_withdrawn",
  "transfer_counter",
]);

/**
 * Udled navigations-target for et klik på én notifikation i "Mine"-fanen.
 * @param {{type?:string, metadata?:object, related_id?:string}} notification
 * @param {string|null|undefined} fallbackLink — TYPE_CONFIG[notification.type]?.link
 * @returns {string|null}
 */
// #4557 (S-M2d): aarsmoede-notifikationer (aabning + de to reminders) skal
// lande direkte paa /board/meeting, ikke det generiske /board — spilleren
// klikkede netop FORDI moedet venter. /board/meeting er selv rute-vagtet
// (AnnualMeetingRoute.jsx falder tilbage til /board hvis moedet allerede er
// lukket), saa et forsinket klik lander stadig et sikkert sted.
// boardMandateAutoAccepted er bevidst UDELADT: moedet er allerede
// underskrevet naar den notifikation fyrer, saa /board (boardroom med det
// nye mandat) er den rigtige landing, ikke ruten der straks ville sende
// spilleren tilbage.
const BOARD_MEETING_TITLE_CODES = new Set([
  "notif.boardMandateOpened.title",
  "notif.boardMandateT1Reminder.title",
  "notif.boardMandateT3Reminder.title",
]);

export function resolveNotificationLink(notification, fallbackLink) {
  const n = notification || {};
  const meta = n.metadata || {};

  // #6923: beskeder om spillerens egne idéer lander på fanen Ideas, ved "Mine idéer".
  if (n.type === "admin_notice" && (meta.communityIdeaAction === "review_revision" || meta.communityIdeaAction === "archived")) {
    return "/roadmap?tab=ideas&myIdeas=1";
  }

  if (TRANSFER_DECISION_TYPES.has(n.type)) {
    return fallbackLink ?? null;
  }

  if (n.type === "squad_below_minimum" && meta.action === "market") {
    return "/auctions";
  }

  // #4943: invitationen til det in-app spoergeskema sendes som admin_notice,
  // som med vilje ikke har et generisk link i TYPE_CONFIG. Slug'en ligger i
  // metadata (samme moenster som #4557's aarsmoede-regel), saa beskeden kan
  // sendes for et hvilket som helst skema uden en ny notifikationstype.
  // /survey/:slug er selv tilstands-vagtet: er skemaet lukket, viser siden
  // tak-fladen frem for et doedt link.
  if (n.type === "admin_notice" && typeof meta.surveySlug === "string" && meta.surveySlug) {
    return `/survey/${meta.surveySlug}`;
  }

  // #8931: "du har fået din plads" fører til truppens side.
  if (n.type === "admin_notice" && (meta.youthSquad === "junior" || meta.youthSquad === "u23")) {
    return `/squads/${meta.youthSquad}`;
  }

  if ((n.type === "board_update" || n.type === "board_critical") && BOARD_MEETING_TITLE_CODES.has(meta.titleCode)) {
    return "/board/meeting";
  }

  // #3491: scout-rapport for en enkelt-rytter-undersøgelse (kind="target",
  // metadata.riderId sat af buildScoutReportReadyNotification) skal lande
  // direkte på scout-fanen — ikke rytterprofilens standardfane, hvor
  // spilleren selv skulle finde den rapport notifikationen handlede om.
  // Mission-fund (intet riderId) falder uændret videre til den generiske
  // #1486-regel og ender på fallbackLink ("/scouting").
  if (n.type === "scout_report_ready" && meta.riderId) {
    return `/riders/${meta.riderId}?tab=scouting`;
  }

  // #1486: rytter-centrerede notifikationer bærer riderId i metadata og
  // deep-linker direkte til rytterprofilen.
  if (meta.riderId) return `/riders/${meta.riderId}`;

  // #921: legacy "Transferrygte" bruger related_id (ingen metadata).
  if (n.type === "transfer_interest" && n.related_id) return `/riders/${n.related_id}`;

  // #1952: resultat-notifikation deep-linker direkte til løbets resultatside.
  // #3243: stage_result bar SAMME metadata.raceId (#2523) men manglede denne
  // regel og faldt til den generiske /resultater.
  // #5317: stage_result bærer OGSÅ metadata.stageNumber (sat af
  // emitStageResultNotifications, backend/lib/notificationService.js), men den
  // blev aldrig lagt i linket — et etapeløbs etape-notifikation landede derfor
  // altid på løbssidens standard-fane (samlet stilling for et løb i gang, jf.
  // RaceDetailPage.jsx's defaultRaceTab), i stedet for netop DEN etapes eget
  // resultat. ?stage=N alene (uden ?tab=) er allerede et gyldigt dybt link til
  // resultat-fanen — samme regel #4581/#1500 bruger for holdresultater/kalenderen
  // — så ingen ny fane-logik er nødvendig, kun at give stage_result sin egen
  // metadata videre. Ældre beskeder uden metadata.stageNumber (sendt før denne
  // rettelse) falder uændret tilbage til det brede løbslink.
  if ((n.type === "race_result" || n.type === "stage_result") && (meta.raceId || n.related_id)) {
    const raceId = meta.raceId || n.related_id;
    if (n.type === "stage_result" && meta.stageNumber != null) {
      return `/races/${raceId}?stage=${meta.stageNumber}`;
    }
    return `/races/${raceId}`;
  }

  // #2180/#3310: selection_warning bærer raceId (samme mønster som
  // race_result/stage_result) og deep-linker til løbets selection-panel i
  // stedet for det generiske kalender-board.
  if (n.type === "selection_warning" && (meta.raceId || n.related_id)) {
    return `/races/${meta.raceId || n.related_id}#selection`;
  }

  // #4759: assistenten udtog dit hold — samme deep-link som selection_warning,
  // så spilleren lander direkte på det udtagne løbs selection-panel og kan
  // rette det med det samme.
  if (n.type === "assistant_filled_squad" && (meta.raceId || n.related_id)) {
    return `/races/${meta.raceId || n.related_id}#selection`;
  }

  // #2832-review (ejer-merge-krav): season_ended bærer den AFSLUTTEDE sæsons
  // id i related_id (emitSeasonEndedNotifications). Uden dette pegede
  // beskeden på det generiske /seasons, som defaulter til den AKTIVE (nye,
  // tomme) sæson lige efter en transition.
  if (n.type === "season_ended" && n.related_id) return `/seasons/${n.related_id}`;

  // #4118/#3517: svar på egen tråd — related_id er post_id, deep-link
  // direkte til tråden i stedet for den generiske forum-forside.
  if (n.type === "forum_thread_reply" && n.related_id) return `/forum/${n.related_id}`;

  // #3200: en direkte besked — related_id er samtale-id'et. Uden denne regel
  // landede spilleren på Beskeder-fanens liste og skulle selv finde tråden
  // igen, selvom notifikationen netop fortalte hvilken samtale det var.
  if (n.type === "dm_message" && (meta.conversationId || n.related_id)) {
    return `/notifications?tab=messages&c=${meta.conversationId || n.related_id}`;
  }

  // #5011: du blev @-tagget. related_id er trådens id; stod tagget i et SVAR,
  // bærer metadata.replyId det konkrete indlæg, og #reply-<id> lander på selve
  // svaret (samme anker ForumPostPage allerede bruger til citat-spring og til
  // "første ulæste svar", #3517/#3451) i stedet for øverst i en lang tråd.
  if (n.type === "forum_mention" && n.related_id) {
    return meta.replyId ? `/forum/${n.related_id}#reply-${meta.replyId}` : `/forum/${n.related_id}`;
  }

  return fallbackLink ?? null;
}

/**
 * i18n-nøglen til knappen i bunden af en UDFOLDET aggregat-linje i indbakken.
 *
 * #5384 gjorde bøtte-listen bredere end auktioner (race_completed), og den
 * første ret valgte tekst på `entry.group === "auction_bidding"`. Det ramte
 * bøtten `bid_received` som utilsigtet kollateral: den linker også til
 * /auctions og havde altid heddet "Vis auktion", men fik nu "Vis detaljer".
 * Destinationen — ikke bøtte-navnet — afgør derfor teksten: peger knappen på
 * auktionshuset, hedder den "Vis auktion"; ellers den generiske "Vis detaljer".
 * Så kan en ny bøtte tilføjes uden at røre denne funktion.
 *
 * @param {string|null|undefined} link — TYPE_CONFIG[entry.type]?.link
 * @returns {"actions.viewAuction"|"actions.viewDetails"}
 */
export function aggregateCtaKey(link) {
  return typeof link === "string" && link.startsWith("/auctions")
    ? "actions.viewAuction"
    : "actions.viewDetails";
}
