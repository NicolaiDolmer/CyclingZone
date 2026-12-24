import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { Trans, useTranslation } from "react-i18next";
import { financeLinkState } from "../lib/financeTelemetry.ts";
import { useTitlesTabCounts } from "../lib/useTitlesTabCounts.ts"; // #9447
import { TabCount } from "../components/ui/Tabs.jsx";
import { supabase } from "../lib/supabase";
import { subscribeAuthedChannel } from "../lib/realtimeChannel";
import { Link as RouterLink, useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router";
import DiscordJoinLink from "../components/DiscordJoinLink.jsx"; // #2761
import ActivityPage from "./ActivityPage.jsx";
import MessagesPanel from "../components/messages/MessagesPanel.jsx"; // #3200
import { fetchUnreadSummary } from "../lib/messagesApi.js"; // #3200
import I18nReadyGate from "../components/I18nReadyGate.jsx"; // #3697
import RiderLink from "../components/RiderLink";
import TeamLink from "../components/TeamLink";
import { logEvent } from "../lib/logEvent";
import { buildInboxEntries, countInboxMessages } from "../lib/inboxDigests.ts"; // #9514
import { useInboxDigestOptions } from "../lib/inboxDigestFlag.ts"; // #9514
import { DigestDetails, DigestToggle, digestText } from "../components/notifications/InboxDigest.tsx"; // #9514
import { formatNavBadgeCount } from "../lib/navBadges.js";
import { resolveNotificationLink, aggregateCtaKey } from "../lib/notificationLink";
import { resolveAggregateLink } from "../components/notifications/aggregateLink.ts"; // #5417
import { notifyUnreadChanged, subscribeUnreadSync } from "../components/notifications/unreadSync.js"; // #6473
import { applyNotificationChanges } from "../lib/instantFeedback.ts";
import { timeoutSignal } from "../lib/timeoutSignal.ts"; // #9447
import { findSupersededUnreadIds } from "../components/notifications/supersededUnread.js"; // #6385
import SeasonSquadPromotions from "../components/notifications/SeasonSquadPromotions.js";
import { useNotificationRaceSquads } from "../components/notifications/useNotificationRaceSquads.ts"; // #8853
import { aggregateRaceId, notificationRaceId } from "../components/notifications/notificationRaceSquad.ts"; // #8853
import RaceLevelBadge from "../components/race/RaceLevelBadge.tsx"; // #8853
import PushInboxButton, { usePushInboxOffer } from "../pwa/push/PushInboxButton.tsx"; // #9447 (før #8784 spor 10 A)
import DeleteReadDialog from "../components/notifications/DeleteReadDialog.tsx"; // #9447
import { DISCORD_INVITE_URL } from "../lib/externalLinks.js"; // #5130
import { formatNumber, formatDate } from "../lib/intl";
import { renderBackendMessage } from "../lib/backendMessage";
import { useActionSummary } from "../hooks/useActionSummary";
import { reportActionFailure } from "../lib/actionTelemetry.js";
import TableTitleBar from "../components/ui/TableTitleBar.tsx"; // #9447
import { WRAP } from "../components/ui/dataTableStyles.js"; // #9447
import {
  Button, EmptyState, ErrorState, PageHeader, SkeletonLines,
  Tabs, TabList, Tab, ToastViewport,
  LightningIcon, TrophyIcon, UndoIcon, AlertTriangleIcon, StarIcon,
  ExchangeIcon, CheckIcon, XIcon, FlagIcon, RocketIcon, CoinIcon,
  ClipboardIcon, PodiumIcon, BellIcon, SearchIcon, InboxIcon,
  ChevronRightIcon, ChevronDownIcon, InfoIcon, MessageIcon, UserIcon,
  DiscordIcon, Link,
} from "../components/ui";

// #9447: bekræftelsen bliver stående, til kaldet er færdigt. Et kald, der hænger,
// må ikke låse spilleren inde i den.
const DELETE_READ_TIMEOUT_MS = 15_000;

// #5130: et link uden for appen (Discord-invite) — klik åbner en ny fane i
// stedet for at gå gennem react-router's navigate(), som ikke kan håndtere en
// fuld https://-URL. Ren funktion så adfærden er testbar uden DOM.
function isExternalNotificationLink(link) {
  return typeof link === "string" && /^https?:\/\//.test(link);
}

// #2761 (ejer-go 23/9 "Ret foerst", foer backfill-udsendelsen): hele kortet
// var klikbart uden en synlig knap, saa det lignede en almindelig besked.
// Kortet faar nu (1) en linje om manager-forummet til den der hellere vil
// blive paa siden, og (2) en synlig, ikke-guld knap der aabner invitationen.
// Den godkendte besked fra 15/9 er uroert; begge dele er egne noegler under
// notif.discordWelcome. Klik paa knappen/forum-linket maa ikke boble op til
// kortets onClick (det ville aabne Discord en gang til eller navigere forkert).
function DiscordWelcomeExtras({ notification, onRead, tBackend }) {
  const markIfUnread = (e) => {
    e.stopPropagation();
    if (!notification.is_read) onRead(notification.id);
  };
  return (
    <>
      <p className="text-cz-2 text-xs mt-1.5 leading-relaxed">
        <Trans
          t={tBackend}
          i18nKey="notif.discordWelcome.forumLine"
          components={{
            forum: <Link as={RouterLink} to="/forum" onClick={markIfUnread} />,
          }}
        />
      </p>
      <DiscordJoinLink
        variant="secondary"
        source="notification_button"
        label={tBackend("notif.discordWelcome.cta")}
        onClick={markIfUnread}
        className="mt-3"
      />
    </>
  );
}

// Role key for PENDING_ROLE — mapped to i18n via pending.role.<key>
const PENDING_ROLE_KEYS = {
  seller_decide: "sellerDecide",
  buyer_decide: "buyerDecide",
  seller_confirm: "sellerConfirm",
  buyer_confirm: "buyerConfirm",
  receiving_decide: "receivingDecide",
  proposing_decide: "proposingDecide",
  receiving_confirm: "receivingConfirm",
  proposing_confirm: "proposingConfirm",
};

const PENDING_KIND_ICON = {
  transfer_offer: ExchangeIcon,
  swap_offer: ExchangeIcon,
};

const TYPE_CONFIG = {
  bid_received:              { Icon: LightningIcon,    color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/auctions" },
  bid_placed:                { Icon: LightningIcon,    color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/auctions" },
  auction_won:               { Icon: TrophyIcon,       color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/auctions" },
  // #3549: sælgerens "afsluttet"-besked — udskilt fra auction_won (købers type)
  // så de to notifikationer aldrig igen kan kollidere når køber og sælger er
  // samme hold. Se auctionFinalization.js.
  auction_sold:              { Icon: CoinIcon,         color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/auctions" },
  auction_lost:              { Icon: UndoIcon,         color: "text-cz-2",        bg: "bg-cz-subtle border-cz-border",           link: "/auctions" },
  auction_outbid:            { Icon: AlertTriangleIcon, color: "text-cz-danger",   bg: "bg-cz-danger/8 border-cz-danger/15",    link: "/auctions" },
  watchlist_rider_auction:   { Icon: StarIcon,         color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/auctions" },
  transfer_offer_received:   { Icon: ExchangeIcon,     color: "text-cz-info",     bg: "bg-cz-info/8 border-cz-info/15",     link: "/transfers" },
  transfer_offer_accepted:   { Icon: CheckIcon,        color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/transfers" },
  transfer_offer_rejected:   { Icon: XIcon,            color: "text-cz-danger",   bg: "bg-cz-danger/8 border-cz-danger/15",    link: "/transfers" },
  transfer_offer_withdrawn:  { Icon: UndoIcon,         color: "text-cz-2",        bg: "bg-cz-subtle border-cz-border",           link: "/transfers" },
  transfer_counter:          { Icon: ExchangeIcon,     color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/transfers" },
  transfer_interest:         { Icon: ExchangeIcon,     color: "text-cz-info",     bg: "bg-cz-info/8 border-cz-info/15",     link: "/transfers" },
  watchlist_rider_listed:    { Icon: StarIcon,         color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/transfers" },
  // #2524: rytteren er væk (slettet/forladt spillet) — ingen deep-link ind i en
  // rytterprofil der ikke findes længere, kun ind i selve ønskelisten.
  watchlist_departed:        { Icon: UndoIcon,         color: "text-cz-2",        bg: "bg-cz-subtle border-cz-border",           link: "/watchlist" },
  contract_expiring:         { Icon: AlertTriangleIcon, color: "text-cz-danger",   bg: "bg-cz-danger/8 border-cz-danger/15",    link: "/team?tab=contracts" }, // #6855
  new_race:                  { Icon: FlagIcon,         color: "text-cz-1",        bg: "bg-cz-subtle border-cz-border",           link: "/races" },
  race_result:               { Icon: PodiumIcon,       color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/resultater" },
  stage_result:              { Icon: PodiumIcon,       color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/resultater" },
  season_started:            { Icon: RocketIcon,       color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/dashboard" },
  season_ended:              { Icon: FlagIcon,         color: "text-cz-1",        bg: "bg-cz-subtle border-cz-border",           link: "/seasons" },
  salary_paid:               { Icon: CoinIcon,         color: "text-cz-warning",  bg: "bg-cz-warning/8 border-cz-warning/15", link: "/finance" },
  sponsor_paid:              { Icon: CoinIcon,         color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/finance" },
  loan_created:              { Icon: CoinIcon,         color: "text-cz-info",     bg: "bg-cz-info/8 border-cz-info/15",     link: "/finance" },
  emergency_loan:            { Icon: AlertTriangleIcon, color: "text-cz-danger",   bg: "bg-cz-danger/8 border-cz-danger/15",    link: "/finance" },
  loan_paid_off:             { Icon: CheckIcon,        color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/finance" },
  board_update:              { Icon: ClipboardIcon,    color: "text-cz-info",     bg: "bg-cz-info/8 border-cz-info/15",     link: "/board" },
  // #3505: mest handlingskrævende bestyrelses-hændelse (tvangssalg, bonus-mål,
  // lag 4-6-konsekvenser fra boardConsequences.js) — danger-styling, samme
  // link som board_update, men manglede sit eget TYPE_CONFIG-entry.
  board_critical:            { Icon: AlertTriangleIcon, color: "text-cz-danger",   bg: "bg-cz-danger/8 border-cz-danger/15",    link: "/board" },
  // #2945: mission-fund har intet riderId → falder tilbage til /scouting.
  // target-undersøgelser SÆTTER metadata.riderId → den generiske #1486-regel
  // (linje ~484) overstyrer dette link med /riders/:riderId automatisk.
  scout_report_ready:        { Icon: SearchIcon,       color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/scouting" },
  // #2842: svar på spillerens egen feedback-indsendelse. Bevidst UDEN link —
  // beskeden ER indholdet, og der findes ingen side at sende spilleren hen til.
  admin_notice:              { Icon: InboxIcon,        color: "text-cz-info",     bg: "bg-cz-info/8 border-cz-info/15" },
  // Gab 2 (#2822): garanteret første notifikation ved holdoprettelse — peger
  // mod auktionshuset (samme CTA som beskeden selv).
  welcome:                   { Icon: RocketIcon,       color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/auctions" },
  // #2180/#3310: 36t-varsel uden manuel udtagelse — deep-link til løbets
  // selection-panel; kalender-boardet som fallback uden raceId.
  selection_warning:         { Icon: AlertTriangleIcon, color: "text-cz-warning",  bg: "bg-cz-warning/8 border-cz-warning/15", link: "/planning?tab=calendar" },
  // #4759: assistenten udtog en HELT tom trup for holdet (sen redning eller
  // late_fill/opt_in-sweepen) — informativ, ikke en advarsel (truppen ER
  // udtaget), samme raceId-metadata-mønster som selection_warning ovenfor.
  assistant_filled_squad:    { Icon: InfoIcon,          color: "text-cz-info",     bg: "bg-cz-info/8 border-cz-info/15",     link: "/planning?tab=calendar" },
  // #7792: et roadmap-punkt du stemte hoejt paa er leveret — Done-fanen viser det med "You voted".
  roadmap_delivered:         { Icon: RocketIcon,       color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/roadmap?tab=done" },
  // #3334: chefscout-skift-forklaring — ingen enkelt rytter at linke til
  // (rammer HELE holdets rapporter), så CTA'en er Scouting-centralen.
  scout_changed:             { Icon: SearchIcon,       color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/scouting" },
  // #3398 (Maiden Win Engine): career-firsts (maiden win/første podium/første
  // trøje/klub-milepæl). Fallback-link er /resultater — metadata.riderId
  // (altid sat når rytteren har et hold) overstyrer med rytterprofilen via
  // #1486-reglen ovenfor.
  career_milestone:          { Icon: TrophyIcon,       color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/resultater" },
  // #4118/#3517: svar på egen forum-tråd. Fallback-link er /forum —
  // related_id (altid sat, se notifyForumThreadReply) overstyrer med den
  // konkrete tråd via den dedikerede regel i notificationLink.js.
  forum_thread_reply:        { Icon: InboxIcon,        color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/forum" },
  // #3200: fallback-linket peger på fanen; resolveNotificationLink deep-linker
  // til selve tråden via related_id (samtale-id'et).
  dm_message:                { Icon: MessageIcon,      color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/notifications?tab=messages" },
  // #5011: du blev @-tagget i et forum-indlæg. Fallback-link er /forum —
  // related_id (trådens id) + metadata.replyId overstyrer med det konkrete
  // indlæg via den dedikerede regel i notificationLink.js.
  forum_mention:             { Icon: InboxIcon,        color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/forum" },
  // #5130: én gang pr. hold — inviterer til Discord-communityet. Eksternt
  // link (ikke en intern rute), åbnes i ny fane af den generiske
  // isExternalNotificationLink-gren i klik-handleren nedenfor.
  // #2761: Discord-maerket (stroke) i stedet for person-ikonet, og kortet faar
  // en synlig knap + en linje om forummet via DiscordWelcomeExtras nedenfor.
  discord_welcome:           { Icon: DiscordIcon,      color: "text-cz-discord", bg: "bg-cz-discord/10 border-cz-discord/20", link: DISCORD_INVITE_URL },

  // #5259: svaret paa en beta-ansoegning. Linket gaar til profilen — det er
  // DER beta-kortet staar, og der spilleren kan traede ud igen eller spoerge
  // en gang til efter et afslag. Uden entry'en ville beskeden falde til
  // DEFAULT_TYPE_CONFIG og give et doedt klik (#4501).
  beta_access_decided:       { Icon: UserIcon,         color: "text-cz-info",    bg: "bg-cz-info/10 border-cz-info/20",         link: "/profile?tab=beta" }, // #5402: Indstillinger har faner

  // #4501: de 19 typer nedenfor fandtes i backendens NOTIFICATION_TYPES, men
  // manglede en TYPE_CONFIG-entry og faldt derfor til DEFAULT_TYPE_CONFIG:
  // generisk klokke, neutral baggrund og INTET link. Kortet beholdt sin
  // cursor-pointer, så et klik lignede en handling og gjorde ingenting —
  // Clarity 25/8-5/9 fangede dem som døde klik på netop de beskeder
  // ("Nyt akademi-talent er ankommet", "Ingen bød på ...", niveau-korrektionen).
  // Samme defekt som #3505 (board_critical) og selection_warning; parity-guarden
  // i NotificationsPage.typeConfigParity.test.ts gør den 4. gentagelse umulig.
  academy_intake_ready:      { Icon: StarIcon,         color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/academy" },
  academy_drip:              { Icon: StarIcon,         color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/academy" },
  academy_signed:            { Icon: CheckIcon,        color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/academy" },
  academy_rejected:          { Icon: XIcon,            color: "text-cz-2",        bg: "bg-cz-subtle border-cz-border",           link: "/academy" },
  // #2491: valget bor paa Graduation Day-siden, ikke laengere paa Academy.
  academy_graduation_ready:  { Icon: RocketIcon,       color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/academy" },
  academy_graduated:         { Icon: RocketIcon,       color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/academy" },
  // Forfremmelse/degradering flytter rytteren mellem akademi og seniortrup —
  // truppen er stedet hvor spilleren ser resultatet.
  academy_promoted:          { Icon: RocketIcon,       color: "text-cz-success",  bg: "bg-cz-success/8 border-cz-success/15", link: "/team" },
  academy_demoted:           { Icon: UndoIcon,         color: "text-cz-2",        bg: "bg-cz-subtle border-cz-border",           link: "/team" },
  academy_intake_expired_compensation: { Icon: CoinIcon, color: "text-cz-warning", bg: "bg-cz-warning/8 border-cz-warning/15", link: "/academy" },
  auction_cancelled:         { Icon: UndoIcon,         color: "text-cz-2",        bg: "bg-cz-subtle border-cz-border",           link: "/auctions" },
  // #8260: neutral tone gælder kun når autobuddet HOLDT føringen (se proxyLeadHeldConfig); stoppet/annulleret/udtømt forbliver rød.
  auction_proxy_outbid:      { Icon: LightningIcon,    color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/auctions" },
  contract_expired_release:  { Icon: UndoIcon,         color: "text-cz-warning",  bg: "bg-cz-warning/8 border-cz-warning/15", link: "/team?tab=contracts" },
  deadline_day_warning:      { Icon: AlertTriangleIcon, color: "text-cz-warning",  bg: "bg-cz-warning/8 border-cz-warning/15", link: "/transfers" },
  emergency_loan_breach:     { Icon: AlertTriangleIcon, color: "text-cz-danger",   bg: "bg-cz-danger/8 border-cz-danger/15",    link: "/finance" },
  // Beskeden selv henviser til dashboardet ("Dit dashboard viser dine egne
  // ryttere før og efter"), så linket følger teksten.
  market_value_level_correction: { Icon: CoinIcon,     color: "text-cz-info",     bg: "bg-cz-info/8 border-cz-info/15",     link: "/dashboard" },
  race_results_imported:     { Icon: PodiumIcon,       color: "text-cz-accent-t", bg: "bg-cz-accent/10 border-cz-accent/15",     link: "/resultater" },
  rider_retired:             { Icon: FlagIcon,         color: "text-cz-2",        bg: "bg-cz-subtle border-cz-border",           link: "/team" },
  squad_below_minimum:       { Icon: AlertTriangleIcon, color: "text-cz-danger",   bg: "bg-cz-danger/8 border-cz-danger/15",    link: "/team?tab=contracts" }, // #6855
  squad_enforced:            { Icon: AlertTriangleIcon, color: "text-cz-warning",  bg: "bg-cz-warning/8 border-cz-warning/15", link: "/team" },
};

const DEFAULT_TYPE_CONFIG = { Icon: BellIcon, color: "text-cz-2", bg: "bg-cz-subtle border-cz-border" };

// #4981: auction_outbid (du MISTEDE føringen) og auction_proxy_outbid (dit
// autobud beholdt den) samles nu i én bøtte pr. auktion. Gruppens titel er den
// nyeste besked, så en BLANDET bøtte skal sige hvor mange af de øvrige der var
// reelle føringstab. Er bøtten ren, siger titlen allerede sandheden om dem
// alle, og linjen ville kun være støj — derfor 0.
function lostLeadCount(entry) {
  const counts = entry.type_counts ?? {};
  const lost = counts.auction_outbid ?? 0;
  const held = counts.auction_proxy_outbid ?? 0;
  return lost > 0 && held > 0 ? lost : 0;
}

const MINE_FILTER_TYPES = {
  all:       null,
  unread:    null,
  // #4501: de nye typer er tilføjet i deres eget filter af samme grund som
  // #3505 — et filter der hedder "Auktioner" må ikke skjule auktions-beskeder.
  auctions:  ["bid_received","bid_placed","auction_won","auction_sold","auction_lost","auction_outbid","auction_cancelled","auction_proxy_outbid","watchlist_rider_auction"],
  transfers: ["transfer_offer_received","transfer_offer_accepted","transfer_offer_rejected","transfer_counter","transfer_offer_withdrawn","transfer_interest","watchlist_rider_listed","watchlist_departed","contract_expiring","contract_expired_release","deadline_day_warning"],
  board:     ["board_update", "board_critical"],
  finance:   ["salary_paid","sponsor_paid","loan_created","emergency_loan","emergency_loan_breach","loan_paid_off"],
};

// Event-type → config. Label-building handled separately via i18n in component.
const EVENT_CONFIG = {
  auction_won:           { Icon: TrophyIcon,    color: "text-cz-accent-t", labelKey: "auctionWon" },
  auction_started:       { Icon: LightningIcon, color: "text-cz-2",        labelKey: "auctionStarted" },
  transfer_accepted:     { Icon: ExchangeIcon,  color: "text-cz-success",  labelKey: "transferAccepted" },
  rider_listed:          { Icon: ClipboardIcon, color: "text-cz-info",     labelKey: "riderListed" },
  season_started:        { Icon: RocketIcon,    color: "text-cz-success",  labelKey: "seasonStarted" },
  season_ended:          { Icon: FlagIcon,      color: "text-cz-2",        labelKey: "seasonEnded" },
  race_results_approved: { Icon: PodiumIcon,    color: "text-cz-accent-t", labelKey: "raceResultsApproved" },
};

const FEED_FILTER_TYPES = {
  all:       null,
  auctions:  ["auction_won","auction_started"],
  transfers: ["transfer_accepted","rider_listed"],
  season:    ["season_started","season_ended","race_results_approved"],
};

// timeAgo builder using i18n strings. Returns short locale-aware relative time.
function buildTimeAgo(t, _i18n) {
  return (dateStr) => {
    const diff = new Date() - new Date(dateStr);
    const m = Math.floor(diff / 60000);
    const h = Math.floor(diff / 3600000);
    const d = Math.floor(diff / 86400000);
    if (m < 1) return t("relativeTime.justNow");
    if (m < 60) return t("relativeTime.minutes", { n: m });
    if (h < 24) return t("relativeTime.hours", { n: h });
    if (d < 7) return t("relativeTime.days", { n: d });
    // Beyond 7 days, fall back to a locale-aware date label (day + short month).
    return formatDate(new Date(dateStr), null, { day: "numeric", month: "short" });
  };
}

function isLegacyWatchlistAuctionNotification(notification, _i18n) {
  if (notification.type !== "watchlist_rider_listed") return false;
  const text = `${notification.title || ""} ${notification.message || ""}`.toLowerCase();
  // Detect via DK ("auktion") or EN ("auction") since legacy notifs persist text
  // that was localised at write-time in either language.
  return text.includes("auktion") || text.includes("auction");
}

// #8260: auction_proxy_outbid dækker både "autobuddet holdt føringen" (god nyhed,
// neutral) og stoppet/annulleret/udtømt autobud (reelle advarsler, rød). Kun beskeden
// med hævnings-koden er neutral; alt andet (også ældre rækker uden kode) bevarer rød.
function proxyLeadHeldConfig(type, metadata) {
  if (type === "auction_proxy_outbid" && metadata?.titleCode !== "notif.autoBidRaised.title") {
    return TYPE_CONFIG.auction_outbid;
  }
  return TYPE_CONFIG[type] || DEFAULT_TYPE_CONFIG;
}

function getNotificationConfig(notification, i18n) {
  if (isLegacyWatchlistAuctionNotification(notification, i18n)) {
    return TYPE_CONFIG.watchlist_rider_auction;
  }
  return proxyLeadHeldConfig(notification.type, notification.metadata);
}

// Build feed-event label using i18n. Falls back to event.type if no labelKey.
function buildFeedLabel(t, event) {
  const cfg = EVENT_CONFIG[event.type];
  if (!cfg) return event.type;
  const params = {
    team: event.team_name || "",
    number: event.meta?.season_number || "",
    race: event.meta?.race_name || "",
    type: event.type,
  };
  return t(`feed.${cfg.labelKey}`, params);
}

function pendingRoleLabel(t, role) {
  const key = PENDING_ROLE_KEYS[role];
  if (key) return t(`pending.role.${key}`);
  return t("pending.role.actionRequired");
}

// #666: notification.metadata.{titleCode, titleParams, messageCode, messageParams}
// renderes via backendMessages-namespace; falder tilbage til n.title/n.message
// for legacy rows uden metadata. Helper holdes ren funktion for genbrug.
function renderNotificationTitle(notification, tBackend) {
  const meta = notification?.metadata;
  if (meta?.titleCode) {
    return renderBackendMessage(
      { code: meta.titleCode, params: meta.titleParams },
      tBackend,
      notification.title,
    );
  }
  return notification.title;
}

// #7337: kontraktvarsler (liste med én rytter pr. linje) og beskeder fra spillet
// (#8931, afsnit) har linjeskift. Øvrige typer, fx squadEnforced, vises uden pre-line.
const LINE_BREAK_MESSAGE_TYPES = new Set(["contract_expiring", "contract_expired_release", "admin_notice"]);
function messageBreaksLines(notification) {
  return LINE_BREAK_MESSAGE_TYPES.has(notification?.type);
}

function renderNotificationMessage(notification, tBackend) {
  const meta = notification?.metadata;
  if (meta?.messageCode) {
    return renderBackendMessage(
      { code: meta.messageCode, params: meta.messageParams },
      tBackend,
      notification.message,
    );
  }
  return notification.message;
}

// #9447 (designgennemgang 17/12): listerne står som RÆKKER med en hårstreg
// imellem, ikke som en kasse pr. besked inde i et kort (PAGE_TEMPLATES T1 "row
// lists inside cards" + TASTE §3 "kort inde i kort"). Rammen er tabel-rammen
// (WRAP), fordi filteret bor øverst i den (TASTE P21, ejer 17/12 valg A).
// Række: 13px lodret luft, titel 13.5px, metalinje i data-font 11px.
// Ingen hover-flade: ikonfeltet har samme tone (bg-cz-subtle) og ville forsvinde i den.
const ROW = "flex items-start gap-3 px-4 py-[13px]";
const ROW_TITLE = "text-[13.5px] leading-snug";
const ROW_META = "mt-1 font-data text-2xs tabular-nums text-cz-3";
const ICON_TILE = "flex h-9 w-9 shrink-0 items-center justify-center rounded-cz bg-cz-subtle";
// Ikon-knap i rækkens højre side: 44 × 44 px trykflade på telefon (P16), trukket
// ind i rækkens luft, så rækken ikke bliver højere af den.
const ROW_ICON_BUTTON =
  "-my-2.5 -me-2.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-cz text-cz-3 transition-colors hover:text-cz-1 sm:-my-1.5 sm:-me-1.5 sm:h-9 sm:w-9";

// Den gule ulæst-prik: samme prik som Forums rækker og menuen.
function UnreadDot() {
  return <span aria-hidden="true" className="me-2 inline-block h-2 w-2 rounded-full bg-cz-accent align-middle" />;
}

/** @type {Map<string, {top: number, expanded: Set<string>, opened: Set<string>}>} */
const inboxScrollByEntry = new Map();

export default function NotificationsPage() {
  const navigate = useNavigate();
  const { key: entryKey } = useLocation();
  const navigationType = useNavigationType();
  const { t, i18n } = useTranslation("notifications");
  const { t: tBackend } = useTranslation("backendMessages");
  const { t: tCommon } = useTranslation("common");
  const titlesTabCounts = useTitlesTabCounts();
  const timeAgo = buildTimeAgo(t, i18n);

  // #3104 etape C: fane-tilstanden bor i URL'en (?tab=…) nu — deep-linkbar
  // (/activity redirecter til /notifications?tab=activity) og tilbage/frem
  // flytter fanen med (#3102 etape 2-læringen; før var det en useState-kopi).
  const [searchParams, setSearchParams] = useSearchParams();
  const VALID_TABS = ["mine", "skal_handles", "ligaen", "activity", "messages"];
  const tabParam = searchParams.get("tab");
  const tab = VALID_TABS.includes(tabParam) ? tabParam : "mine";

  function setTab(next) {
    setSearchParams(prev => {
      const params = new URLSearchParams(prev);
      if (next === "mine") params.delete("tab");
      else params.set("tab", next);
      // #3200: en åben tråd hører kun til Beskeder-fanen. Uden denne
      // oprydning ville ?c=<id> hænge ved i URL'en efter et faneskift og
      // åbne tråden igen næste gang man klikker Beskeder.
      if (next !== "messages") params.delete("c");
      return params;
    }, { replace: true });
  }

  // #3200: den åbne DM-tråd bor i URL'en, så en notifikation kan deep-linke
  // hertil og tilbage-knappen gør det man forventer.
  const openConversationId = tab === "messages" ? searchParams.get("c") : null;

  // Bemærk: UDEN `replace`, i modsætning til setTab ovenfor. Et faneskift er et
  // tilstandsskift på den samme side, men at åbne en samtale er et NAVIGATIONS-
  // skridt: på mobil viser panelet enten listen eller tråden, aldrig begge. Med
  // `replace: true` overskrev `?c=` den aktuelle history-post, så Androids
  // tilbage-knap forlod indbakken i stedet for at gå tilbage til samtalelisten
  // (CodeRabbit 8/9).
  function setOpenConversation(next) {
    setSearchParams(prev => {
      const params = new URLSearchParams(prev);
      params.set("tab", "messages");
      if (next) params.set("c", next);
      else params.delete("c");
      return params;
    });
  }

  // #3200: badgen skal vaere rigtig OGSAA naar man lander paa Mine/Skal
  // handles/Ligaen/Min Aktivitet. Uden dette kald stod DM-badgen paa 0 indtil
  // man foerste gang aabnede Beskeder-fanen. MessagesPanel holder den
  // opdateret bagefter, mens fanen er aaben.
  const [unreadMessages, setUnreadMessages] = useState(0);
  useEffect(() => {
    let alive = true;
    fetchUnreadSummary()
      .then(summary => { if (alive) setUnreadMessages(summary?.unreadConversations ?? 0); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // Mine tab
  const [confirmedNotifications, setNotifications] = useState(/** @type {any[]} */ ([]));
  const [pendingNotificationChanges, setPendingNotificationChanges] = useState([]);
  const notifications = /** @type {any[]} */ (applyNotificationChanges(confirmedNotifications, pendingNotificationChanges));
  const raceSquads = useNotificationRaceSquads(notifications); // #8853
  const { options: digestOptions } = useInboxDigestOptions(); // #9514 (tom, indtil serveren har svaret)
  const incomingNotifications = useRef(new Map());
  const insertSequence = useRef(0);
  const [notifLoading, setNotifLoading] = useState(true);
  // #6473: en stille genindlaesning der blev startet FOER en mark-read/slet maa ikke
  // overskrive den nyere lokale tilstand med gamle raekker (og to stille loads kan
  // lande i omvendt raekkefoelge). Hver load og hver mutation tager et nyt nummer.
  const loadGen = useRef(0);
  // #2849 bølge 6: manglende fejltilstand (audit-fund #5) — supabase-fejl faldt
  // tidligere tavst tilbage til en tom liste (data || []), umuligt at skelne fra
  // "ingen notifikationer". ErrorState + retry gør fejlen synlig.
  const [notifLoadError, setNotifLoadError] = useState(false);
  const mineFilterParam = searchParams.get("mineFilter");
  const mineFilter = mineFilterParam && (mineFilterParam === "unread" || Object.hasOwn(MINE_FILTER_TYPES, mineFilterParam))
    ? mineFilterParam
    : "all";
  const [markingAll, setMarkingAll] = useState(false);
  // #9447: "Slet læste" er en stille knap i sidehovedet; det røde står på
  // bekræftelsen, der spørger, før noget slettes.
  const [confirmingDeleteRead, setConfirmingDeleteRead] = useState(false);
  // Efter sletning findes knappen ikke mere; så går fokus til den aktive fane.
  const deleteReadButtonRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
  const tabsRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const [expandedAggregates, setExpandedAggregates] = useState(() => inboxScrollByEntry.get(entryKey)?.expanded ?? new Set());
  // #9514: en samlet linje markeres læst, når den foldes ud. Dens rækker bliver
  // stående under "Ulæste", til spilleren skifter filter, så den kan læses færdig.
  const [openedIds, setOpenedIds] = useState(() => inboxScrollByEntry.get(entryKey)?.opened ?? new Set());
  // #4332: userId er STATE, ikke en ref. Realtime-effekten nedenfor skal
  // gen-subscribe når bruger-id'et lander, og en ref udløser ingen re-render —
  // den gamle `[userIdRef.current]`-dependency virkede kun fordi
  // loadNotifications tilfældigvis altid kaldte en setState EFTER ref-skrivningen.
  const [userId, setUserId] = useState(null);
  // #3012: markRead/markManyRead/deleteMany/deleteNotif/deleteAllRead
  // ignorerede tidligere { error } — optimistiske opdateringer der divergerede
  // fra serveren i stilhed indtil næste reload. markAllRead (nedenfor) gjorde
  // det allerede rigtigt (ruller tilbage via loadNotifications) og er skabelonen.
  const [toasts, setToasts] = useState([]);

  function dismissToast(id) {
    setToasts(prev => prev.filter(item => item.id !== id));
  }

  // #9447 (ejer 17/12): push-tilbuddet er en stille knap i Mine-rammens
  // filterrække, ikke et kort over listen. Når push er slået til, forsvinder
  // knappen, og en kvittering peger på Indstillinger.
  // Fejler det, efter at spilleren har sagt ja, bliver knappen stående.
  const pushOffer = usePushInboxOffer({
    active: tab === "mine",
    onEnabled: () => showToast(`push-enabled-${Date.now()}`, "success", tCommon("push.offer.done")),
    onError: () => showToast(`push-error-${Date.now()}`, "danger", tCommon("push.error")),
  });

  function showToast(id, tone, title) {
    setToasts(prev => [...prev, { id, tone, title }]);
  }

  function notifyMutationFailed(action, error, context) {
    const id = `notif-error-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    showToast(id, "danger", t("error.mutationFailed"));
    reportActionFailure(action, { reason: error?.message, context });
  }

  // Ligaen tab
  const [events, setEvents] = useState([]);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedLoaded, setFeedLoaded] = useState(false);
  const [feedLoadError, setFeedLoadError] = useState(false);
  const feedFilterParam = searchParams.get("feedFilter");
  const feedFilter = feedFilterParam && Object.hasOwn(FEED_FILTER_TYPES, feedFilterParam) ? feedFilterParam : "all";

  // Skal handles tab — kanonisk "kræver handling"-summary (#271 Slice A).
  // Hook'en henter + realtime-opdaterer via /api/inbox/pending, så badge-tallet
  // matcher Dashboard "Næste træk" og Min Aktivitet uden duplikeret logik.
  const { pending, loading: pendingLoading, loaded: pendingLoaded } = useActionSummary();

  /**
   * @param {"mineFilter" | "feedFilter"} key
   * @param {string} value
   */
  function setInboxFilter(key, value) {
    setOpenedIds(new Set());
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (value === "all") next.delete(key);
      else next.set(key, value);
      return next;
    }, { replace: true });
  }

  function rememberInboxPosition() {
    // Store the history entry's position before the destination unmounts the list.
    inboxScrollByEntry.set(entryKey, { top: window.scrollY, expanded: expandedAggregates, opened: openedIds });
    const oldest = inboxScrollByEntry.keys().next().value;
    if (inboxScrollByEntry.size > 20 && oldest !== undefined) inboxScrollByEntry.delete(oldest);
  }

  /** @param {string} destination @param {string} [notificationType] */
  function navigateFromInbox(destination, notificationType) {
    rememberInboxPosition();
    // #4025: Økonomi kan se, hvilken besked spilleren kom fra.
    navigate(destination, destination.startsWith("/finance")
      ? { state: financeLinkState("inbox", notificationType) } : undefined);
  }

  /** @param {import("react").MouseEvent<HTMLDivElement>} event */
  function rememberEmbeddedLink(event) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
        !(event.target instanceof Element)) return;
    const link = event.target.closest("a[href]");
    if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self") ||
        link.origin !== window.location.origin || link.pathname === window.location.pathname) return;
    rememberInboxPosition();
  }

  const listReady = (tab === "mine" && !notifLoading && !notifLoadError) ||
    (tab === "ligaen" && feedLoaded && !feedLoading && !feedLoadError) ||
    (tab === "skal_handles" && pendingLoaded && !pendingLoading);
  useLayoutEffect(() => {
    if (navigationType !== "POP" || !listReady) return;
    const saved = inboxScrollByEntry.get(entryKey);
    if (!saved) return;
    inboxScrollByEntry.delete(entryKey);
    window.scrollTo({ top: saved.top, behavior: "instant" });
  }, [entryKey, listReady, navigationType]);

  useEffect(() => { loadNotifications(); }, []);

  // #6473: laest i en anden fane / fanen var sovende -> genindlaes stille (uden
  // spinner) saa listen og Beskeder-taelleren ikke staar fast indtil refresh.
  // Egne aendringer ("local") er allerede opdateret optimistisk.
  useEffect(() => subscribeUnreadSync((source) => {
    if (source !== "external") return;
    loadNotifications({ quiet: true });
    fetchUnreadSummary()
      .then(summary => setUnreadMessages(summary?.unreadConversations ?? 0))
      .catch(() => {});
  }), []);

  useEffect(() => {
    if (tab === "ligaen" && !feedLoaded) loadFeed();
  }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps -- feedLoaded er bevidst udeladt: feedet hentes ved faneskift, ikke når flaget sættes

  // Realtime: personlige notifikationer
  useEffect(() => {
    if (!userId) return;
    return subscribeAuthedChannel("notifs-page-v2", channel =>
      channel.on("postgres_changes", {
        event: "INSERT", schema: "public", table: "notifications",
        filter: `user_id=eq.${userId}`,
      }, payload => {
        const incoming = incomingNotifications.current;
        incoming.set(payload.new.id, { sequence: ++insertSequence.current, row: payload.new });
        if (incoming.size > 200) incoming.delete(incoming.keys().next().value);
        setNotifications(prev => prev.some((row) => row.id === payload.new.id) ? prev : [payload.new, ...prev].slice(0, 200));
      })
    );
  }, [userId]);

  // Realtime: aktivitetsfeed. #4010: session-gatet — uden gaten connectede den
  // med den opake api-nøgle og blev afvist med MalformedJWT.
  useEffect(() => subscribeAuthedChannel("activity-feed-live", channel =>
    channel.on("postgres_changes", { event: "INSERT", schema: "public", table: "activity_feed" },
      payload => setEvents(prev => [payload.new, ...prev].slice(0, 100)))
  ), []);

  // Pending decisions hentes + realtime-opdateres af useActionSummary (#271 Slice A).

  async function loadNotifications({ quiet = false } = {}) {
    const gen = ++loadGen.current;
    const startSequence = insertSequence.current;
    if (!quiet) setNotifLoading(true);
    if (!quiet) setNotifLoadError(false);
    const { data: { user } } = await supabase.auth.getUser();
    // #1792: udløbet/ugyldig session → user=null; stop før user.id (auth-flow redirecter til /login)
    if (!user) { setNotifLoading(false); return; }
    setUserId(user.id);
    const { data, error } = await supabase
      .from("notifications")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) {
      // #6473: en stille genindlaesning maa ikke erstatte en vist liste med fejlskaerm
      if (!quiet) { setNotifLoadError(true); setNotifLoading(false); }
      return;
    }
    if (gen !== loadGen.current) {
      if (!quiet) setNotifLoading(false);
      return;
    }
    // #6385: ulæste bud-beskeder for afgjorte auktioner er skjult i listen men
    // talte med i badgen — læs dem stille, så tallet er sandt.
    const hiddenUnread = new Set(findSupersededUnreadIds(data || []));
    const arrived = [...incomingNotifications.current.values()]
      .filter(({ sequence, row }) => sequence > startSequence && row.user_id === user.id)
      .reverse().map(({ row }) => row);
    const loadedIds = new Set((data ?? []).map(({ id }) => id));
    setNotifications([...arrived.filter(({ id }) => !loadedIds.has(id)), ...(data ?? [])].slice(0, 200));
    setNotifLoadError(false);
    setNotifLoading(false);
    if (hiddenUnread.size) {
      const { error: healError } = await supabase.from("notifications")
        .update({ is_read: true }).in("id", [...hiddenUnread]);
      if (healError) {
        reportActionFailure("notification_heal_superseded", { reason: healError.message, context: { count: hiddenUnread.size } });
      } else {
        // Lokal laest-tilstand foerst NU, naar DB er opdateret (ellers vises noget andet end badgen taeller)
        setNotifications(prev => prev.map(n => (hiddenUnread.has(n.id) ? { ...n, is_read: true } : n)));
        notifyUnreadChanged();
      }
    }
  }

  async function loadFeed() {
    setFeedLoading(true);
    setFeedLoadError(false);
    const { data, error } = await supabase
      .from("activity_feed")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) { setFeedLoadError(true); setFeedLoading(false); setFeedLoaded(true); return; }
    setEvents(data || []);
    setFeedLoading(false);
    setFeedLoaded(true);
  }


  async function changeNotifications(kind, ids, write, action, context) {
    loadGen.current += 1;
    const change = { kind, ids: new Set(ids) };
    setPendingNotificationChanges((pending) => [...pending, change]);
    try {
      const error = await write();
      if (error) throw error;
      setNotifications((rows) => applyNotificationChanges(rows, [change]));
      notifyUnreadChanged();
      return true;
    } catch (error) {
      notifyMutationFailed(action, error, context);
      return false;
    } finally {
      // A GET started while the mutation was in flight can still contain old
      // rows. Keep the new base and discard only this operation's overlay.
      loadGen.current += 1;
      setPendingNotificationChanges((pending) => pending.filter((entry) => entry !== change));
    }
  }

  async function markRead(id) {
    return changeNotifications("read", [id], async () => {
      const { error } = await supabase.from("notifications").update({ is_read: true }).eq("id", id);
      return error;
    }, "notification_mark_read", { notificationId: id });
  }

  async function markManyRead(ids) {
    if (!ids?.length) return;
    return changeNotifications("read", ids, async () => {
      const { error } = await supabase.from("notifications").update({ is_read: true }).in("id", ids);
      return error;
    }, "notification_mark_many_read", { count: ids.length });
  }

  async function deleteMany(ids) {
    if (!ids?.length) return;
    return changeNotifications("delete", ids, async () => {
      const { error } = await supabase.from("notifications").delete().in("id", ids);
      return error;
    }, "notification_delete_many", { count: ids.length });
  }
  function toggleAggregate(key) {
    setExpandedAggregates(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  async function markAllRead() {
    if (!userId) return;
    setMarkingAll(true);
    try {
      const unread = confirmedNotifications.filter(({ is_read }) => !is_read).map(({ id }) => id);
      // #4017: write only unread rows, including ones outside the loaded page.
      const changed = await changeNotifications("read", unread, async () => {
        const { error } = await supabase.from("notifications")
          .update({ is_read: true }).eq("user_id", userId).eq("is_read", false);
        return error;
      }, "notification_mark_all_read", { count: unread.length });
      if (changed) await loadNotifications({ quiet: true });
    } finally {
      setMarkingAll(false);
    }
  }

  async function deleteNotif(id) {
    return changeNotifications("delete", [id], async () => {
      const { error } = await supabase.from("notifications").delete().eq("id", id);
      return error;
    }, "notification_delete", { notificationId: id });
  }

  async function deleteAllRead() {
    const readIds = confirmedNotifications.filter((n) => n.is_read).map((n) => n.id);
    if (!readIds.length) return;
    await changeNotifications("delete", readIds, async () => {
      const deadline = timeoutSignal(DELETE_READ_TIMEOUT_MS);
      try {
        const { error } = await supabase.from("notifications").delete()
          .eq("user_id", userId).eq("is_read", true)
          .abortSignal(deadline.signal);
        return error;
      } finally {
        deadline.dispose();
      }
    }, "notification_delete_all_read", { count: readIds.length });
    // Også efter en fejl: serveren kan have slettet, selv om svaret ikke nåede frem.
    // Ikke afventet: bekræftelsen lukker, når sletningen er færdig, ikke når listen er hentet igen.
    void loadNotifications({ quiet: true });
  }
  // #9514: en samlet linje tæller som én besked, så fanen, undertitlen og
  // filteret siger det samme antal, som spilleren kan se på listen.
  const unreadCount = countInboxMessages(notifications, digestOptions).unread;
  const messageCount = countInboxMessages(notifications, digestOptions).total;

  const mineEntries = /** @type {any[]} */ (buildInboxEntries(notifications, digestOptions, n => {
    if (mineFilter === "unread") return !n.is_read || (Boolean(digestOptions.academy || digestOptions.season) && openedIds.has(n.id));
    const types = MINE_FILTER_TYPES[mineFilter];
    if (!types) return true;
    const matchesType = types.includes(n.type);
    if (mineFilter === "auctions") return matchesType || isLegacyWatchlistAuctionNotification(n, i18n);
    if (mineFilter === "transfers") return matchesType && !isLegacyWatchlistAuctionNotification(n, i18n);
    return matchesType;
  }));

  const feedTypes = FEED_FILTER_TYPES[feedFilter];
  const filteredEvents = feedTypes ? events.filter(e => feedTypes.includes(e.type)) : events;

  // Build pending-list items with localised primary/secondary text.
  const pendingItems = [
    ...pending.transfer_offers.map(item => {
      const price = item.price;
      const primary = price != null
        ? t("pending.transferPrimary", { rider: item.rider_name, price: formatNumber(price) })
        : t("pending.transferUnknownPrice", { rider: item.rider_name });
      const secondary = t("pending.transferSecondary", {
        team: item.counterparty_team_name || t("pending.unknownTeam"),
        role: pendingRoleLabel(t, item.role),
      });
      return { ...item, primary, secondary };
    }),
    ...pending.swap_offers.map(item => {
      const primary = t("pending.swapPrimary", {
        offered: item.offered_rider_name,
        requested: item.requested_rider_name,
      });
      const team = item.counterparty_team_name || t("pending.unknownTeam");
      const role = pendingRoleLabel(t, item.role);
      const secondary = item.cash_adjustment !== 0
        ? t("pending.swapSecondaryWithCash", {
            team,
            cash: formatNumber(item.cash_adjustment),
            role,
          })
        : t("pending.swapSecondaryNoCash", { team, role });
      return { ...item, primary, secondary };
    }),
  ].sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));

  return (
    <div className="max-w-4xl mx-auto" onClickCapture={rememberEmbeddedLink}>
      {/* #2849 bølge 6 + #9447: kanonisk PageHeader. actions-slotten bærer højst to
          stille handlinger (secondary sm, PAGE_TEMPLATES "action cluster"): "marker
          alle læst" og "slet læste". Ingen rød knap i sidehovedet; det røde står på
          bekræftelsen nederst i filen. */}
      <PageHeader
        title={t("page.title")}
        subtitle={
          tab === "mine"
            ? t("page.subtitleMine", { count: unreadCount })
            : tab === "skal_handles"
              ? t("page.subtitleHandle", { count: pending.counts.total })
              : tab === "activity"
                ? t("page.subtitleActivity")
                : tab === "messages"
                  ? t("page.subtitleMessages", { count: unreadMessages })
                  : t("page.subtitleLeague")
        }
        actions={tab === "mine" ? (
          <>
            {unreadCount > 0 && (
              <Button variant="secondary" size="sm" onClick={markAllRead}
                loading={markingAll} disabled={markingAll}>
                {markingAll ? t("actions.markingAll") : t("actions.markAllRead")}
              </Button>
            )}
            {confirmedNotifications.some(n => n.is_read) && (
              <Button ref={deleteReadButtonRef} variant="secondary" size="sm" onClick={() => setConfirmingDeleteRead(true)}>
                {t("actions.deleteRead")}
              </Button>
            )}
          </>
        ) : null}
      />

      {/* Primary tabs */}
      <div ref={tabsRef}>
      <Tabs value={tab} onChange={setTab} className="mb-4">
        <TabList label={t("page.title")} overflowHint>
          {[
            { key: "mine",         label: t("tabs.mine"),    badge: unreadCount },
            { key: "skal_handles", label: t("tabs.handle"),  badge: pending.counts.total },
            { key: "ligaen",       label: t("tabs.league") },
            // #3104 etape C: Min Aktivitet (<245 sessions/30 dage) ind som fane
            // her frem for eget Marked-nav-punkt — handlingscentret bor hvor
            // spillerne allerede kigger (Indbakken, 6.152 sessions).
            { key: "activity",     label: t("tabs.activity") },
            // #3200: beskeder mellem managers. Badgen tæller SAMTALER med
            // ulæst, ikke beskeder — den svarer på "hvor mange steder venter
            // nogen på mig".
            { key: "messages",     label: t("tabs.messages"), badge: unreadMessages },
          ].map(tt => (
            <Tab key={tt.key} value={tt.key} className="flex items-center gap-2">
              {tt.label}
              {titlesTabCounts && tt.badge ? <TabCount value={formatNavBadgeCount(tt.badge)} /> : null}
              {!titlesTabCounts && tt.badge > 0 && (
                <span className="px-1.5 py-0.5 text-xs font-bold rounded-cz-pill bg-cz-accent text-cz-on-accent leading-none">
                  {formatNavBadgeCount(tt.badge)}
                </span>
              )}
            </Tab>
          ))}
        </TabList>
      </Tabs>
      </div>

      {tab === "mine" ? (
        // #9447 (TASTE P21, ejer 17/12 valg A): filteret står øverst i listens
        // ramme som ord med pil (TableTitleBar), ikke som en bred vælger på egen
        // linje. Rammen og filteret bliver stående; kun kroppen skifter mellem
        // indlæsning, fejl, tom og rækker (PAGE_TEMPLATES "canonical states"), så
        // et filter, der tømmer listen, altid kan slås fra igen.
        <div className={WRAP}>
          {/* #9447: "Slå push til" står til højre i filterrækken. Computer: kittets
              trailing-plads. Telefon (trailing er skjult under 640 px): samme
              linje, knappen som søskende til højre for filteret. */}
          <div className="flex items-stretch max-sm:border-b max-sm:border-cz-border">
          <TableTitleBar
            className="min-w-0 flex-1 max-sm:border-b-0"
            trailing={pushOffer.visible ? (
              <PushInboxButton busy={pushOffer.busy} onClick={pushOffer.enable} />
            ) : null}
            page="inbox-mine"
            choices={[{
              key: "category",
              ariaLabel: t("filter.mineSelectLabel"),
              value: mineFilter,
              onChange: e => setInboxFilter("mineFilter", e.target.value),
              options: [
                { value: "all", label: t("filter.all", { count: messageCount }) },
                { value: "unread", label: t("filter.unread", { count: unreadCount }) },
                { value: "auctions", label: t("filter.auctions") },
                { value: "transfers", label: t("filter.transfers") },
                { value: "board", label: t("filter.board") },
                { value: "finance", label: t("filter.finance") },
              ],
            }]}
          />
          {pushOffer.visible && (
            <div className="flex flex-none items-center py-1 pe-3 sm:hidden">
              <PushInboxButton busy={pushOffer.busy} onClick={pushOffer.enable} testId="push-inbox-enable-mobile" />
            </div>
          )}
          </div>
          {notifLoading ? (
            <div className="p-4"><SkeletonLines lines={5} /></div>
          ) : notifLoadError ? (
            <div className="p-4">
              <ErrorState
                description={t("error.notifications")}
                action={<Button size="sm" variant="secondary" onClick={loadNotifications}>{t("error.retry")}</Button>}
              />
            </div>
          ) : mineEntries.length === 0 ? (
            // Tom-tilstanden står i rammen under filteret, som i tabellerne
            // (DataTable `empty`). Filtret nulstilles i stedet for et generisk link.
            <div className="p-4">
              <EmptyState
                icon={<BellIcon size={32} />}
                title={mineFilter === "unread" ? t("empty.noneUnread") : t("empty.noneInCategory")}
                description={t("empty.noneHint")}
                action={
                  <Button size="sm" variant="secondary" onClick={() => setInboxFilter("mineFilter", "all")}>
                    {t("empty.showAllCta")}
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="divide-y divide-cz-border">
              {mineEntries.map(entry => {
                if (entry.kind === "single") {
                  const n = entry.notification;
                  const config = getNotificationConfig(n, i18n);
                  const Icon = config.Icon;
                  // #3496/#3491: udtrukket til lib/notificationLink.js (ren funktion,
                  // testbar uden DOM) — se dens header for hvorfor tilbuds-/scout-
                  // notifikationer ikke længere altid overstyres af den generiske
                  // rytterprofil-regel.
                  const link = resolveNotificationLink(n, config.link);
                  // #4501: cursor-pointer sad på ALLE kort, også dem hvor klikket
                  // ikke kunne gøre noget (læst besked uden destination). Musen
                  // lovede en handling der ikke fandtes — derfor var 16 af 17 rage
                  // clicks på fladen på desktop, hvor cursoren overhovedet ses.
                  // Nu bærer kun rækker med noget at gøre affordancen.
                  const isActionable = !n.is_read || Boolean(link);
                  return (
                    <div key={n.id}
                      className={`${ROW}${isActionable ? " cursor-pointer" : ""}`}
                      onClick={isActionable ? () => {
                        if (!n.is_read) markRead(n.id);
                        if (!link) return;
                        // #5130: discord_welcome's link er en ekstern URL —
                        // navigate() forstår kun interne ruter.
                        if (isExternalNotificationLink(link)) {
                          logEvent("discord_invite_clicked", { source: "notification" });
                          window.open(link, "_blank", "noopener,noreferrer");
                        } else {
                          navigateFromInbox(link, n.type);
                        }
                      } : undefined}>
                      <div className={`${ICON_TILE} ${config.color}`}>
                        {Icon ? <Icon size={18} /> : <InfoIcon size={18} aria-hidden="true" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className={`${ROW_TITLE} ${n.is_read ? "font-medium text-cz-2" : "font-semibold text-cz-1"}`}>
                          {!n.is_read && <UnreadDot />}
                          {renderNotificationTitle(n, tBackend)}
                          <RaceLevelBadge squad={raceSquads.get(notificationRaceId(n) ?? "")} className="ms-1.5" />{/* #8853 */}
                        </p>
                        <p className={`text-cz-2 text-xs mt-0.5 leading-relaxed${messageBreaksLines(n) ? " whitespace-pre-line" : ""}`}>
                          {/* #1486: rytter-notifikationer linker beskeden til rytterprofilen
                              når metadata.riderId findes; RiderLink falder selv tilbage til
                              ren tekst for legacy-rækker uden riderId. */}
                          <RiderLink id={n.metadata?.riderId} stopPropagation
                            className={n.metadata?.riderId ? "hover:text-cz-accent-t transition-colors" : ""}>
                            {renderNotificationMessage(n, tBackend)}
                          </RiderLink>
                        </p>
                        {n.type === "season_started" && (
                          <SeasonSquadPromotions
                            promotions={n.metadata?.squadPromotions}
                            onOpenSquad={() => { if (!n.is_read) markRead(n.id); }}
                          />
                        )}
                        {n.type === "discord_welcome" && (
                          <DiscordWelcomeExtras notification={n} onRead={markRead} tBackend={tBackend} />
                        )}
                        <p className={ROW_META}>{timeAgo(n.created_at)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={e => { e.stopPropagation(); deleteNotif(n.id); }}
                        aria-label={t("actions.deleteAria")}
                        className={ROW_ICON_BUTTON}>
                        <XIcon size={16} />
                      </button>
                    </div>
                  );
                }
                // Aggregate
                const config = proxyLeadHeldConfig(entry.type, entry.sample_metadata);
                const AggIcon = config.Icon;
                const isExpanded = expandedAggregates.has(entry.key);
                const allRead = !entry.any_unread;
                const ids = entry.items.map(i => i.id);
                // #5384-followup (ejer 19/9): en samlet løbs-linje er ÉN
                // hændelse — løbet — ikke en stak gentagelser. Derfor ingen
                // tæller-badge, intet "(×N)" og ÉN tidsangivelse. Auktions-
                // bøtterne er uændrede: dér ER N'et selve pointen (hvor mange
                // gange blev du overbudt).
                const isRaceCompleted = entry.group === "race_completed";
                // #5417: en samlet løbslinje går til LØBET, ikke resultat-hubben.
                const aggregateLink = resolveAggregateLink(entry, config.link);
                // #9514: en samlet linje har sin egen tekst og ét tidspunkt.
                const digest = entry.digest ? digestText(entry.digest, t, i18n.resolvedLanguage) : null;
                const digestId = digest ? `digest-${entry.items[entry.items.length - 1].id}` : "";
                const isOneEvent = isRaceCompleted || Boolean(digest);
                const toggleEntry = () => {
                  if (entry.any_unread) markManyRead(ids);
                  // #9514: med kontakten tændt bliver en udfoldet samlet linje stående
                  // under "Ulæste". Slukket opfører alle grupper sig som før.
                  if (digestOptions.academy || digestOptions.season) setOpenedIds(prev => new Set([...prev, ...ids]));
                  toggleAggregate(entry.key);
                };
                return (
                  <div key={entry.key}>
                    <div className={`${ROW} cursor-pointer`}
                      onClick={toggleEntry}>
                      <div className={`${ICON_TILE} relative ${config.color}`}>
                        {AggIcon ? <AggIcon size={18} /> : <InfoIcon size={18} aria-hidden="true" />}
                        {!isOneEvent && (
                          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-cz-pill
                            bg-cz-accent text-cz-on-accent text-3xs font-bold flex items-center justify-center leading-none">
                            {entry.count > 99 ? "99+" : entry.count}
                          </span>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className={`${ROW_TITLE} ${allRead ? "font-medium text-cz-2" : "font-semibold text-cz-1"}`}>
                          {entry.any_unread && <UnreadDot />}
                          {/* #5384-followup: linjens ansigt er LØBET når navnet
                              findes som struktureret data (groupNotifications'
                              race_name). Ellers resultat-beskedens egen titel —
                              vi parser aldrig løbsnavnet ud af fritekst. */}
                          {digest ? digest.title : entry.race_name
                            ? t("aggregate.raceResultTitle", { race: entry.race_name })
                            : renderNotificationTitle({ metadata: entry.sample_metadata, title: entry.sample_title }, tBackend)}
                          <RaceLevelBadge squad={raceSquads.get(aggregateRaceId(entry) ?? "")} className="ms-1.5" />{/* #8853 */}
                          {!isOneEvent && (
                            <> <span className="text-cz-3 font-normal">{t("aggregate.countSuffix", { count: entry.count })}</span></>
                          )}
                        </p>
                        <p className="text-cz-2 text-xs mt-0.5 leading-relaxed">{digest ? digest.message : renderNotificationMessage({ metadata: entry.sample_metadata, message: entry.sample_message }, tBackend)}</p>
                        {/* #5384-followup: hver career-milepæl i bøtten får sin
                            egen dæmpede linje, synlig UDEN at folde ud — det er
                            netop den sætning ("X won for the first time in Y")
                            der før forsvandt bag et tæller-tal. Ren tekst, ingen
                            RiderLink: hele rækken er klik-fladen (markér læst +
                            fold ud), og et link midt i den ville stjæle klikket.
                            Rytterprofilen er stadig ét klik væk i den udfoldede
                            liste nedenfor. */}
                        {entry.extra_items?.length > 0 && (
                          <div className="mt-1 flex flex-col gap-0.5">
                            {entry.extra_items.map(item => (
                              <p key={item.id} className="text-cz-3 text-xs leading-relaxed">
                                {renderNotificationMessage(item, tBackend)}
                              </p>
                            ))}
                          </div>
                        )}
                        {entry.digest?.squadPromotions && (
                          <SeasonSquadPromotions promotions={entry.digest.squadPromotions}
                            onOpenSquad={() => {
                              // Kun skiftets egen besked: resten af linjen er ikke set, før den foldes ud.
                              const anchor = entry.items.find(item => item.type === "season_started");
                              if (anchor && !anchor.is_read) markRead(anchor.id);
                            }} />
                        )}
                        <p className={ROW_META}>
                          {isOneEvent
                            ? timeAgo(entry.latest_at)
                            : t("aggregate.firstLatest", { first: timeAgo(entry.earliest_at), latest: timeAgo(entry.latest_at) })}
                          {/* #4981: bøtten "auction_bidding" blander auction_outbid (du
                              MISTEDE føringen) og auction_proxy_outbid (dit autobud
                              beholdt den). Titlen følger den nyeste besked, så en blandet
                              bøtte må sige hvor mange af de andre der var reelle tab —
                              ellers kunne "Dit autobud beholdt føringen (×4)" skjule dem. */}
                          {lostLeadCount(entry) > 0 && (
                            <> · {t("aggregate.lostLeadShare", { count: lostLeadCount(entry) })}</>
                          )}
                        </p>
                      </div>
                      {digest ? (
                        <DigestToggle className={ROW_ICON_BUTTON} expanded={isExpanded} controls={digestId} onToggle={toggleEntry} />
                      ) : (
                      <span className="mt-1 flex shrink-0 items-center text-cz-3" aria-label={isExpanded ? t("aggregate.collapse") : t("aggregate.expand")} aria-hidden>
                        {isExpanded ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                      </span>
                      )}
                      <button
                        type="button"
                        onClick={e => { e.stopPropagation(); deleteMany(ids); }}
                        className={ROW_ICON_BUTTON}
                        aria-label={t("actions.deleteAllAria")}>
                        <XIcon size={16} />
                      </button>
                    </div>
                    {isExpanded && (
                      // Den udfoldede liste hører til rækken over: indrykket under
                      // teksten og uden egen streg, så den ikke ligner en ny række.
                      <div className="flex flex-col gap-2 pb-[13px] pe-4 ps-16">
                        {digest ? (
                          <div id={digestId}><DigestDetails entry={entry} timeAgo={timeAgo} original={n => ({ title: renderNotificationTitle(n, tBackend), message: renderNotificationMessage(n, tBackend) })} /></div>
                        ) : (
                        <ul className="flex flex-col gap-1.5 max-h-64 overflow-y-auto">
                          {entry.items.map(item => (
                            <li key={item.id} className="flex items-start gap-2 text-xs">
                              <span className="min-w-20 whitespace-nowrap font-data text-2xs tabular-nums leading-relaxed text-cz-3">{timeAgo(item.created_at)}</span>
                              <span className={`text-cz-2 flex-1${messageBreaksLines(item) ? " whitespace-pre-line" : ""}`}>
                                {/* #1486: link til rytterprofil når riderId findes i metadata */}
                                <RiderLink id={item.metadata?.riderId} stopPropagation
                                  className={item.metadata?.riderId ? "hover:text-cz-accent-t transition-colors" : ""}>
                                  {renderNotificationMessage(item, tBackend)}
                                </RiderLink>
                              </span>
                            </li>
                          ))}
                        </ul>
                        )}
                        {aggregateLink && (
                          <Button variant="secondary" size="sm" className="self-end inline-flex items-center gap-1"
                            onClick={e => { e.stopPropagation(); navigateFromInbox(aggregateLink, entry.type); }}>
                            {/* #5384: bøtten dækker nu også race_completed (race_result/
                                stage_result/career_milestone), ikke kun auktioner.
                                Teksten afgøres af DESTINATIONEN, ikke bøtte-navnet —
                                se aggregateCtaKey (bid_received linker også til
                                /auctions og skal blive ved med at hedde "Vis auktion"). */}
                            {digest ? digest.cta : t(aggregateCtaKey(aggregateLink))} <ChevronRightIcon size={14} aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : tab === "skal_handles" ? (
        <>
          {pendingLoading && !pendingLoaded ? (
            <div className={WRAP}><div className="p-4"><SkeletonLines lines={5} /></div></div>
          ) : pending.counts.total === 0 ? (
            <EmptyState
              icon={<CheckIcon size={32} />}
              title={t("empty.noPending")}
              description={t("empty.noPendingHint")}
              action={
                <Button size="sm" variant="secondary" onClick={() => navigate("/transfers")}>
                  {t("empty.browseMarketCta")}
                </Button>
              }
            />
          ) : (
            <div className={WRAP}>
            <div className="divide-y divide-cz-border">
              {pendingItems.map(item => {
                const PendingIcon = PENDING_KIND_ICON[item.kind];
                return (
                <div key={`${item.kind}-${item.id}`}
                  className={`${ROW} cursor-pointer`}
                  onClick={() => { logEvent("notification_clicked", { kind: item.kind }); navigateFromInbox(item.link); }}>
                  <div className={`${ICON_TILE} text-cz-accent-t`}>
                    {PendingIcon ? <PendingIcon size={18} /> : <InfoIcon size={18} aria-hidden="true" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className={`${ROW_TITLE} font-medium text-cz-1`}>{item.primary}</p>
                    <p className="text-cz-2 text-xs mt-0.5 leading-relaxed">{item.secondary}</p>
                    <p className={ROW_META}>{timeAgo(item.updated_at)}</p>
                  </div>
                  <ChevronRightIcon size={14} className="text-cz-accent-t shrink-0 mt-1" aria-hidden="true" />
                </div>
                );
              })}
            </div>
            </div>
          )}
        </>
      ) : tab === "activity" ? (
        // #3104 etape C: hele markeds-handlingscentret (egne under-faner +
        // refresh) som fane-indhold — samme mønster som RacePointsPage i
        // Resultat-hubben (#3102 etape 2).
        <I18nReadyGate ns="activity"><ActivityPage /></I18nReadyGate>
      ) : tab === "messages" ? (
        // #3200: beskeder mellem managers. Fanen bærer den åbne tråd i URL'en
        // (?c=<id>) af samme grund som fanen selv ligger der (#3104 etape C) —
        // en dm_message-notifikation deep-linker direkte hertil.
        <I18nReadyGate ns="messages">
          <MessagesPanel
            conversationId={openConversationId}
            onSelectConversation={setOpenConversation}
            onUnreadChange={setUnreadMessages}
          />
        </I18nReadyGate>
      ) : (
        // Ligaen — samme ramme som Mine: feed-filteret øverst i rammen (#9447).
        <div className={WRAP}>
          <TableTitleBar
            page="inbox-league"
            choices={[{
              key: "category",
              ariaLabel: t("filter.feedSelectLabel"),
              value: feedFilter,
              onChange: e => setInboxFilter("feedFilter", e.target.value),
              options: [
                { value: "all", label: t("filter.all", { count: events.length }) },
                { value: "auctions", label: t("filter.auctions") },
                { value: "transfers", label: t("filter.transfers") },
                { value: "season", label: t("filter.season") },
              ],
            }]}
          />
          {feedLoading ? (
            <div className="p-4"><SkeletonLines lines={5} /></div>
          ) : feedLoadError ? (
            <div className="p-4">
              <ErrorState
                description={t("error.feed")}
                action={<Button size="sm" variant="secondary" onClick={loadFeed}>{t("error.retry")}</Button>}
              />
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={<FlagIcon size={32} aria-hidden="true" />}
                title={t("empty.noFeed")}
                description={t("empty.noFeedHint")}
                action={
                  <Button size="sm" variant="secondary" onClick={() => navigate("/auctions")}>
                    {t("empty.goToAuctionsCta")}
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="divide-y divide-cz-border">
              {filteredEvents.map((event) => {
                const cfg = EVENT_CONFIG[event.type] || { Icon: null, color: "text-cz-2" };
                const FeedIcon = cfg.Icon;
                const label = buildFeedLabel(t, event);
                return (
                  <div key={event.id} className={ROW}>
                    <div className={`${ICON_TILE} ${cfg.color}`}>
                      {FeedIcon ? <FeedIcon size={18} /> : <InfoIcon size={18} aria-hidden="true" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className={`${ROW_TITLE} font-medium ${cfg.color}`}>
                        {label}
                      </p>
                      {event.rider_name && (
                        <p className="text-cz-2 text-xs mt-0.5 leading-relaxed">
                          <RiderLink id={event.rider_id}
                            className="hover:text-cz-accent-t cursor-pointer transition-colors">
                            {event.rider_name}
                          </RiderLink>
                          {event.amount > 0 && (
                            <span className="text-cz-accent-t font-data tabular-nums ms-2">
                              {formatNumber(event.amount)} CZ$
                            </span>
                          )}
                        </p>
                      )}
                      {event.team_name && event.type !== "season_started" && event.type !== "season_ended" && (
                        <p className="text-cz-3 text-xs mt-0.5">
                          <TeamLink id={event.team_id} className="hover:text-cz-accent-t transition-colors">{event.team_name}</TeamLink>
                        </p>
                      )}
                    </div>
                    <span className="mt-0.5 shrink-0 whitespace-nowrap font-data text-2xs tabular-nums text-cz-3">{timeAgo(event.created_at)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {/* #9447: bekræftelsen bærer det røde, ikke knappen i sidehovedet. */}
      <DeleteReadDialog
        open={confirmingDeleteRead}
        onClose={() => setConfirmingDeleteRead(false)}
        onConfirm={deleteAllRead}
        getFocusTarget={() => deleteReadButtonRef.current
          ?? tabsRef.current?.querySelector('[role="tab"][aria-selected="true"]')}
      />
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
