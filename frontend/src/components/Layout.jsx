import { financeLinkState } from "../lib/financeTelemetry.ts";
import { PUBLIC_ROADMAP_CATEGORY_FILTER } from "../lib/roadmapVoting.js";
import { useState, useEffect, useLayoutEffect, useId, useRef, useCallback, Suspense } from "react";
import { Outlet, Link, NavLink, useNavigate, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { supabase, authHeaders } from "../lib/supabase"; // #4348: kanonisk kopi
import { leaveIfSessionLost } from "../lib/lostSession.ts";
import { readOwnTeam, ERRORS_BEFORE_MESSAGE } from "../lib/ownTeamRead.ts";
import { rememberAccountOnDevice } from "../lib/knownDevice.ts";
import TeamUnknown from "./TeamUnknown.tsx";
import { sharedApiFetch, TAB_SHARE_MS } from "../lib/tabShare.ts"; // #9369
import { startPresenceHeartbeat, readOnlineCountFromPresence } from "../lib/presenceHeartbeat.ts"; // #6343
import { apiFetch } from "../lib/apiFetch.ts"; // #5242: Retry-After-respekt + centraliseret 401-vej (afløser den lokale expireSessionIfRejected, se #5233 fund 2)
import { subscribeAuthedChannel } from "../lib/realtimeChannel";
import { LOCKED_SALES_REFRESH_EVENT } from "./finance/LockedSaleEscrows.tsx"; // #6181
import { refreshMarketBalance, useMarketBalance } from "../data/marketBalance.ts";
import { ACTIVE_SURVEY_SLUG } from "../lib/survey.js"; // #4943
import SetupWizardModal from "./SetupWizardModal";
import { lazyWithRetry } from "../lib/lazyWithRetry.js";
// #2602 · lazy: modalen aabnes kun ved klik paa Kontakt — dens kode (+i18n-traek)
// skal ikke belaste hovedbundlet (perf-gate: 888 KB > 885 KB-loftet uden lazy).
// #5014: lazyWithRetry (ikke bart React.lazy), samme retry-vaern som App.jsx's
// route-chunks — ellers klassificeres et stale-chunk-load som render_error i
// stedet for chunk_load_error, og #4595's auto-reload trigges aldrig.
const FeedbackModal = lazyWithRetry(() => import("./FeedbackModal.jsx"));
import MobileQuickNav from "./MobileQuickNav";
import PhoneQuickNav from "./navigation/PhoneQuickNav.tsx"; // #9465
import SidebarBalance from "./navigation/SidebarBalance.tsx"; // #9181
import { useMenuHeader } from "../lib/menuHeader.ts"; // #9181
import NavGroupSignal from "./navigation/NavGroupSignal.tsx"; // #9153
import RaceControlBanner from "./RaceControlBanner";
import PreviousDateSettlingNotice from "./PreviousDateSettlingNotice.tsx"; // #9435
import RacePauseInfoBar from "./RacePauseInfoBar.tsx";
import LanguageSwitcher from "./LanguageSwitcher";
import { Wordmark } from "./Brand";
import DiscordJoinLink from "./DiscordJoinLink";
import {
  MenuIcon, BellIcon, ChevronDownIcon, ChevronLeftIcon,
  // #8816: ét stroke-ikon pr. menupunkt (navIconFor nedenfor)
  DashboardIcon, CyclingHelmetIcon, WalletIcon, AcademyIcon, ClubIcon,
  InboxIcon, MessageIcon, TeamIcon, JerseyIcon, StopwatchIcon, StarIcon,
  ClipboardIcon, BriefcaseIcon, EyeIcon, CalendarIcon, SearchIcon, GavelIcon,
  ExchangeIcon, TagIcon, PlayIcon, PodiumIcon, TrophyIcon, ChartLineIcon, UserIcon,
  SettingsIcon, CrownIcon, InfoIcon, BookOpenIcon, RoadIcon, RocketIcon, EditIcon, LockIcon,
  ArrowUpIcon, AlertTriangleIcon, CheckIcon, RefreshIcon,
} from "./ui/icons";
import { ToastViewport } from "./ui/Toast.jsx"; // #9504
import { readAcademyMenuVisibility } from "../lib/featureFlagRequests.ts";
import { readCachedAcademyNav, writeCachedAcademyNav } from "../lib/academyNavVisibility";
import { facilitiesNavItem } from "../lib/facilitiesNavVisibility";
import { useFacilities } from "../lib/useFacilities";
import { scoutingNavItem } from "../lib/scoutingNavVisibility";
import { useScoutingCentral } from "../lib/useScoutingCentral";
import { pathMatchesNavItem } from "../lib/navMatching.js";
import { buildNavBadgeCounts, resolveNavBadgeCount, formatNavBadgeCount } from "../lib/navBadges.js";
import { reportActionFailure } from "../lib/actionTelemetry.js";
import { confirmLeave, forgetLeave } from "../lib/leaveGuard.ts"; // #9504
import { subscribeUnreadSync } from "./notifications/unreadSync.js"; // #6473
import {
  loadPatchNotesMeta, isPatchNotesUnread, readLastSeenPatchNotes, writeLastSeenPatchNotes,
  buildNavDotFlags, resolveNavDot, pickPatchNotesMarker,
} from "../lib/patchNotesUnread.js";
import {
  isRoadmapUnread, readLastSeenRoadmap, latestRoadmapCreatedAt,
} from "../lib/roadmapUnread.ts"; // #5673: samme prik-recipe som patch notes
import { syncSeenMarkers } from "../lib/seenMarkers6515.ts"; // #6515: prikkerne foelger brugeren
import { setAccountFloor, clearAccountFloor } from "../lib/accountFloor8968.ts"; // #8968: intet fra før kontoen er ulæst
import { clearDashboardReserveHints } from "../lib/dashboardReserveHints.ts"; // #9181
import ProBadge from "./ProBadge";
import { useActionSummary } from "../hooks/useActionSummary";
import { useSelectionReminder } from "../hooks/useSelectionReminder.js"; // #4983
import { resolveNavDotTone, NAV_DOT_TONE_CLASS } from "../lib/selectionReminder.js"; // #4983
import { useUserProfile } from "../lib/userProfile.jsx"; // #3034
import RiderRatingModeGate from "./rider/RiderRatingModeGate.jsx"; // #5435
import { youthSquadNavItems, YOUTH_SQUAD_PATHS } from "../lib/youthSquadPages.ts"; // #5519
import { useYouthSquadPages, useYouthSquadPagesSync } from "../lib/useYouthSquadPages.ts"; // #5519
import { loadFeatureFlagStages, isBetaStage } from "../lib/featureStage.ts"; // #5404
import BetaBadge from "./ui/BetaBadge.tsx"; // #5404
import { SENTENCE_CASE_FLAG_KEY, isSentenceCaseOn, applySentenceCase, resolveSentenceCase, readCachedSentenceCase, writeCachedSentenceCase } from "../lib/sentenceCaseFlag.ts"; // #8725, #9156
import { SENTENCE_CASE } from "./ui/sentenceCase.ts"; // #8725, #9153
import { isGroupOpen, openActiveGroup, summarizeGroupSignals, withoutQuickNavItems, movePlanningIntoClubhouse } from "../lib/navOpenGroups.ts"; // #8816, #9153
import { useAppBadge } from "../pwa/appBadge.ts"; // #6584
import { countUnreadMessages } from "../data/unreadMessages.ts"; // #9514
import { isPlayApp } from "../pwa/playApp.ts"; // #6584
import { KEYBOARD_SHORTCUTS_FLAG_KEY, isKeyboardShortcutsOn } from "../lib/hotkeys/flag.ts"; // #6915
import { DESKTOP_NAV_QUERY, PHONE_NAV_FLAG_KEY, isPhoneNavOn, readCachedPhoneNav, resolvePhoneNav, writeCachedPhoneNav } from "../lib/phoneNav.ts"; // #9465
import { menuHasNews } from "../lib/phoneMenuNews.ts"; // #9465
import { listenForPageIntent } from "../lib/pageIntent.ts"; // #8009
import PhoneMenu, { preloadPhoneMenu } from "./navigation/PhoneMenu.tsx"; // #9465: henter selv menuen (og React Aria), når kontakten er tændt
const SidebarSearch = lazyWithRetry(() => import("./navigation/SidebarSearch.tsx")); // #8816
// #6915/#9073: tastaturgenvejene hentes kun, når keyboard_shortcuts_6915 er tændt for spilleren.
const ShortcutsLayer = lazyWithRetry(() => import("./shortcuts/ShortcutsLayer.tsx"));

const API = import.meta.env.VITE_API_URL;

// #1027 Track A — data-tunge tabel-sider får full-bleed content-wrapper, så brede
// rytter-/auktions-tabeller bruger den tilgængelige bredde (ingen klippede kolonner +
// side-whitespace samtidig). Alle andre sider beholder den læsbare max-w-6xl.
// Filter-paneler cappes per-side (max-w-[1600px]) så form-inputs ikke strækkes.
// "/team" tilføjet per #1186 — trup-tabellen (14 stat-kolonner) var klemt i max-w-5xl.
// "/transfers" tilføjet per #1675 — market-fanens evne-tabel + listen havde for meget
// side-whitespace i den smalle max-w-4xl; cards/header cappes per-side i selve siden.
// "/training" tilføjet per #2446 — roster-tabellen (9 kolonner) blev klippet i
// højre side i max-w-6xl samtidig med spildt whitespace; samme klasse som /team.
// "/resultater" tilføjet per #3102 etape 2 — hubben er T2 nu: arkiv-fanen er
// biblioteks-tabellen (5 kolonner) og point-fanen er point-tabellerne pr.
// løbsklasse. Uden ruten her ville begge være klemt i max-w-6xl.
// #3104 etape C: "/rider-rankings", "/global-rank" og "/staff" udgik — de tre
// ruter redirecter nu (rangliste-fanerne bor under /standings, som allerede er
// wide; personale-fanen bor i /klub, der bevidst forbliver T1 max-w-4xl —
// staff-tabellens kolonner er kompakte nok, og SCROLLER fanger overløb).
// #3102 etape 3: "/races" og "/planner" udgik (ruterne redirecter);
// "/planning" arver deres T2-behov — holdudtagelses-boardet skal ud til kanten
// på store skærme (#2568-ejer-kravet gælder uændret i hubben).
// #3454: "/academy" tilføjet — rosteret bruger den kanoniske DataTable
// (T2-recipe, sticky navnekolonne) og var fejlagtigt fanget i shellens
// max-w-6xl selvom sidens egen container allerede stod på max-w-[1600px]
// (samme fejlklasse som #1675/#1186/#2446 — se PAGE_TEMPLATES.md).
// #3858: "/race-centre" er en T2 wide data-side (sendefladen skal have plads til
// tre kort-kolonner) — den capper selv på 1600px, shellen må bare ikke klemme
// den ned i max-w-6xl.
// #5519: U23 team- og Junior team-siderne er T2 som /team (samme DataTable).
// #9504: "/planning/workbench" er den nye planlægningsside (T2, samme 1600px-cap som "/planning").
const WIDE_CONTENT_ROUTES = new Set(["/riders", "/watchlist", "/auctions", "/team", "/transfers", "/training", "/planning", "/planning/workbench", "/standings", "/resultater", "/race-centre", "/academy", "/roadmap/contributions", ...YOUTH_SQUAD_PATHS]);
// #2849 bølge 4: T3-profil/detalje-sider (PAGE_TEMPLATES.md) ejer hele fladen —
// hero-båndet skal bleede edge-to-edge (til sidebar-kanten), og siden sætter selv
// indre max-w-5xl + padding. Layout-containeren dropper derfor padding + cap helt
// for disse ruter (før: RaceDetail kompenserede med negative margins og bleedte
// kun til content-boksens kant).
// Bølge 5: de fire profil-sider (/riders/:id, /teams/:id, /managers/:teamId,
// /staff/:id) migreret til T3 — /teams/ flyttet hertil fra det tidligere
// WIDE_CONTENT_PREFIXES (#1675), som dermed udgik. Prefixerne matcher kun
// detalje-ruterne: list-siderne (/riders, /staff, …) er exact-paths uden slash.
// #3102 etape 3: FULL_BLEED_EXCLUDE ("/races/strategy") udgik — ruten
// redirecter til Planlægnings-hubben, så prefixet matcher kun /races/:raceId nu.
const FULL_BLEED_PREFIXES = ["/races/", "/riders/", "/teams/", "/managers/", "/staff/", "/board/meeting"];
function isFullBleedRoute(pathname) {
  return FULL_BLEED_PREFIXES.some(p => pathname.startsWith(p));
}

// #8816 (TASTE v2, ejer 26/11): stroke-ikoner fra spillets eget sæt i stedet for
// prikker, ét pr. punkt (P7). Alle går gennem IconBase, så stregen er den samme.
// Slås op på ruten, så punkterne fra lib/*NavVisibility ikke skal kende ikonerne.
// Vises kun bag kontakten sentence_case_8725; slukket står prikken som før.
const NAV_ICONS = {
  "/dashboard": DashboardIcon,
  "/notifications": InboxIcon,
  "/forum": MessageIcon,
  "/team": TeamIcon,
  "/training": StopwatchIcon,
  "/finance": WalletIcon,
  "/academy": AcademyIcon,
  "/board": ClipboardIcon,
  "/sponsors": BriefcaseIcon,
  "/scouting": EyeIcon,
  "/klub": ClubIcon,
  "/planning": CalendarIcon,
  "/squads/junior": CyclingHelmetIcon,
  "/riders": SearchIcon,
  "/auctions": GavelIcon,
  "/transfers": ExchangeIcon,
  "/transfers?tab=market": TagIcon,
  "/watchlist": StarIcon,
  "/race-centre": PlayIcon,
  "/resultater": PodiumIcon,
  "/standings": TrophyIcon,
  "/seasons": ChartLineIcon,
  "/profile": SettingsIcon,
  "/pro": CrownIcon,
  "/help": InfoIcon,
  "/rules": BookOpenIcon,
  "/roadmap": RoadIcon,
  "/patch-notes": RocketIcon,
  "/admin": LockIcon,
  "/admin/growth": ArrowUpIcon,
  "/admin/fairplay": AlertTriangleIcon,
  "/admin/value-transition": RefreshIcon,
  "/admin/value-preview": EyeIcon,
};
// #8816 hierarki A (TASTE P5, regel A): gruppenavnet har punkternes størrelse,
// halvfed, dæmpet farve (sidebar-2, over 4,5:1 på den navy menu i lys og mørk)
// og lidt luft ovenover. #9153 (ejer + beta 4/12): teksten var for stor og der
// var for meget luft, så punkter og gruppenavne står nu i den gamle menus 13 px
// med mindre luft. På touch er hvert punkt og hver overskrift mindst 44 px høj
// (TASTE P16). Kun bag kontakten; slukket gælder de gamle klasser foran.
const NAV_ITEM_TOUCH_9153 = "sentence:pointer-coarse:min-h-11";
const NAV_GROUP_HEADER_8816 = "sentence:pt-3 sentence:pb-1 sentence:pointer-coarse:min-h-11";
const NAV_GROUP_LABEL_8816 = "sentence:text-[13px] sentence:leading-5 sentence:font-semibold";
function navIconFor(to) {
  if (NAV_ICONS[to]) return NAV_ICONS[to];
  if (to.startsWith("/managers/")) return UserIcon;
  if (to.startsWith("/admin/surveys/")) return CheckIcon;
  if (YOUTH_SQUAD_PATHS.includes(to)) return JerseyIcon;
  return null;
}
// Ikonet som element (ikke en komponent slået op under render). Skjult indtil
// kontakten sætter data-sentence-case; arver tekstens farve (guld når aktiv).
function navIconElement(to) {
  const Icon = navIconFor(to);
  return Icon ? <Icon size={16} className="hidden sentence:block shrink-0" /> : null;
}

// #3104 etape A: Min Managerprofil flyttet hertil fra Klubhus. Den lå midt i
// spillets daglige arbejdsflade med under 245 sessions/30 dage; den hører til
// de personlige punkter ved Indstillinger, ikke mellem Økonomi og Indbakke.
// #3104 etape D: /pro fik ingen indgang nogen steder i frontend'en — ejeren
// besluttede 27/7 at den skal bo her, gated på at betalingsflowet er
// færdigtestet. Ejer-go 20/8 om at åbne indgangen selv (linket lander på
// /pro-siden, som stadig viser sin egen pause-tilstand indtil CHECKOUT_PAUSED
// flippes separat i backend/lib/billingCheckout.js — de to er bevidst afkoblet).
function buildBottomItems(t, team, viewerId) {
  return [
    // #9181: punktets plads holdes fri, til holdet er hentet, så resten af gruppen står stille.
    ...(team?.id || viewerId ? [{ to: `/managers/${team?.id ?? ""}`, label: t("nav.item.managerProfile"), waiting: !team?.id }] : []),
    { to: "/profile",     label: t("nav.item.profile") },
    ...(isPlayApp() ? [] : [{ to: "/pro", label: t("nav.item.pro") }]), // #6584: intet køb i Play-appen
    { to: "/help",        label: t("nav.item.help") },
    { to: "/rules",       label: t("nav.item.rules") },
    // #5673: guld-prik når nyeste roadmap_items.created_at er nyere end
    // spillerens localStorage-lastSeen — se lib/roadmapUnread.ts + Layout()'s
    // egne useEffects nedenfor. Samme prik-recipe (og storage-strategi) som
    // Patch Notes lige nedenfor.
    { to: "/roadmap",     label: t("nav.item.roadmap"), dot: true, dotLabel: t("a11y.unreadRoadmap") },
    // #3811: guld-prik når nyeste patch note-dato er nyere end spillerens
    // localStorage-lastSeen — se lib/patchNotesUnread.js + Layout()'s egne
    // useEffects nedenfor. dotFlags løses op i NavItem, samme recipe som badge.
    { to: "/patch-notes", label: t("nav.item.patchNotes"), dot: true, dotLabel: t("a11y.unreadPatchNotes") },
  ];
}

// #3102: admin-gruppen stod ordret to steder (gruppe-opslaget i useEffect og
// navGroups i render) og var allerede drevet fra hinanden — kun det ene sted
// havde exact:true på /admin, så "Admin" lyste op sammen med underpunktet på
// hver /admin/*-side. Én kilde nu, så de ikke kan drifte igen.
// #3196: waitlist/sprint-metrics/attribution/retention konsolideret til ÉT
// "Vækst"-punkt (/admin/growth, faner internt) — ejer-direktiv om at samle
// vækst-data ét sted i stedet for fire spredte sub-nav-punkter.
// #3498: Fair play (/admin/fairplay, #3138) havde intet nav-punkt, kun direkte
// URL — ejer-beslutning 8/8 om at give den samme synlighed som Vækst.
function buildAdminGroup(t, isOwner = false) {
  return {
    key: "admin", label: t("nav.group.admin"),
    items: [
      { to: "/admin", label: t("nav.item.admin"), exact: true },
      { to: "/admin/growth", label: t("nav.item.growth") },
      { to: "/admin/fairplay", label: t("nav.item.fairplay") },
      // #4943: spørgeskema-resultaterne. Ruten er generisk på slug; menupunktet
      // peger på det aktive skema (ACTIVE_SURVEY_SLUG i lib/survey.js).
      { to: `/admin/surveys/${ACTIVE_SURVEY_SLUG}`, label: t("nav.item.survey") },
      // #3750: ejer-only (OWNER_USER_IDS via /api/admin/owner-check) — skjult for andre admins.
      ...(isOwner ? [{ to: "/admin/value-transition", label: t("nav.item.valueTransition") }] : []),
      // #5686: værdi-forhåndsvisningen (gaten for værdikørslen), også ejer-only.
      ...(isOwner ? [{ to: "/admin/value-preview", label: t("nav.item.valuePreview") }] : []),
    ],
  };
}

// #3104: `team` udgik som parameter da Min Managerprofil (det eneste punkt der
// brugte holdets id) flyttede til bund-menuen. Grupperne her afhænger nu kun af
// flag-tilstand, så useEffect'ens opslag og render-kaldet ikke længere kan give
// forskellige menuer for samme bruger.
function buildNavGroups(t, academyEnabled = false, facilitiesEnabled = false, scoutSystemEnabled = false, youthSquadPagesEnabled = false, boardMandateBeta = false) {
  return [
    {
      // #3104 etape A: sorteret efter faktisk brug (Clarity, sessions/30 dage,
      // målt 27/7) i stedet for den historiske rækkefølge punkterne blev tilføjet i.
      // Indbakke var appens 3.-mest besøgte side (6.152) men lå på 10. plads, og
      // Økonomi (2.258) lå efter Bestyrelse (959). Grupperingen er stadig efter
      // opgave — kun rækkefølgen indeni følger tallene.
      key: "klubhus", label: t("nav.group.klubhus"),
      items: [
        { to: "/dashboard",      label: t("nav.item.dashboard") },     // 7.350
        { to: "/notifications",  label: t("nav.item.notifications"), badge: true }, // 6.152
        // Forum-synlighed (#3199, ejer-beslutning 25/8): flyttet op til lige
        // efter Indbakke, så den gule ulæst-prik sidder i øjenhøjde ved siden
        // af den prik, spillerne allerede reagerer på — var tidligere sidst i
        // gruppen ("ingen brugsdata endnu"). Sessions-tallene i kommentarerne
        // herunder er stadig fra #3104/#3199-målingen (27/7), ikke genmålt
        // for forum specifikt. #4118/#3451: gul prik ved ulæst tråd-aktivitet
        // — samme prik-recipe som Patch Notes (dot: true, dotFlags i NavItem),
        // ikke et nyt visuelt sprog. Se forumUnread-state + fetchForumUnread
        // nedenfor.
        { to: "/forum", label: t("nav.item.forum"), dot: true, dotLabel: t("a11y.unreadForum") },
        { to: "/team",           label: t("nav.item.team") },          // 5.955
        // #5519 (HANDOFF 2/9 pkt. 1, artboard 3a): U23 team + Junior team lige
        // efter My Team, bag kontakten youth_squad_pages (tom liste når slukket).
        ...youthSquadNavItems(youthSquadPagesEnabled, t),
        { to: "/training",       label: t("nav.item.training") },      // 2.732
        { to: "/finance",        label: t("nav.item.finance") },       // 2.258
        ...(academyEnabled ? [{ to: "/academy", label: t("nav.item.academy") }] : []), // 2.054
        // #5404: Beta-badge naar bestyrelsens mandat-model (board_mandate_model_enabled)
        // er i stadiet beta for viewer — samme flag-evaluering HelpPage bruger
        // (fetchPlayerFeatureFlags), afledt til off|beta|on via lib/featureStage.ts.
        { to: "/board",          label: t("nav.item.board"), beta: boardMandateBeta }, // 959
        // #4265 (ejer-direktiv 25/8): bestyrelsen og sponsorerne er adskilt i
        // UI'et. Sponsor-forhandlingen laa paa Board-fladen; den har nu sin egen
        // side ved siden af Board — kontrakten for adskillelsen er BOARD_RULES.md §5.
        { to: "/sponsors",       label: t("nav.item.sponsors") },
        // #8816 (ejer 26/11): Spejder stod her før; nu i Marked-gruppen nedenfor (ruten uændret).
        ...facilitiesNavItem(facilitiesEnabled, t),                    // 612
        // #3104 etape C: Personale (~400 sessions) er en fane i Klub nu
        // (/klub?tab=staff) — eget nav-punkt udgik, Klubhus 10 → 9 punkter.
      ],
    },
    {
      // #3102 etape 3: alle fire planlægnings-flader (Holdudtagelse · Formplan ·
      // Strategi · Kalender) er faner i Planlægnings-hubben nu — gruppen er endt
      // på ét punkt (kontrakten: én kalender-sandhed, /calendar redirecter).
      // Formplanens kill-switch (peak_planner_enabled) gater ikke længere et
      // nav-punkt; fanen selv viser plannerens tom-state når flaget er off.
      key: "planlaegning", label: t("nav.group.planlaegning"),
      items: [
        // #4983: dot: true — gul markering når en kommende trup mangler før
        // fristen, rød inde i assistentens late fill-horisont. Samme
        // item-specifikke prik-recipe som Patch Notes (#3811); tonen slås op
        // i dotTones (selectionReminder.ts), så en almindelig prik forbliver guld.
        {
          to: "/planning", label: t("nav.item.planning"), dot: true,
          dotLabel: t("a11y.selectionReminder"),
          dotLabelUrgent: t("a11y.selectionReminderUrgent"),
        },
      ],
    },
    {
      key: "marked", label: t("nav.group.marked"),
      items: [
        { to: "/riders",       label: t("nav.item.riders") },
        { to: "/auctions",     label: t("nav.item.auctions") },
        // #987: excludeQuery så "Transfers" ikke lyser op når man står på
        // transferliste-genvejen (?tab=market) — kun én af de to er aktiv.
        // #3521: badge: true — ubesvarede indgående tilbud (samme kilde som
        // Indbakkens "Skal handles"-fane, se buildNavBadgeCounts). Kun det
        // primære punkt, ikke transferliste-genvejen nedenfor.
        { to: "/transfers",    label: t("nav.item.transfers"), excludeQuery: "tab=market", badge: true },
        { to: "/transfers?tab=market", label: t("nav.item.transferList") },
        { to: "/watchlist",    label: t("nav.item.watchlist") },
        // #8816 (ejer 26/11): Spejder bor ved markedet, hvor rytterne findes; kom fra Klubhus.
        ...scoutingNavItem(scoutSystemEnabled, t),
        // #3104 etape C: Min Aktivitet (<245 sessions) er en fane i Indbakken nu
        // (/notifications?tab=activity) — eget nav-punkt udgik.
      ],
    },
    {
      // #1609: "League"-gruppen nedlagt — Teams/H2H/Season-Preview er konsolideret
      // ind i Standings-hub'en (linse + drawer). Hub'en bor her som "League & standings".
      // #3102 etape 1: gruppen er renset til rene KIGGE-flader — planlægnings-
      // genvejene (holdudtagelse, kalender) er flyttet til Planlægning ovenfor.
      key: "resultater", label: t("nav.group.resultater"),
      items: [
        // #3858: Race Centre er dagens sendeflade og står ØVERST i gruppen —
        // "hvad sker der lige nu" kommer før "hvad er sket".
        { to: "/race-centre",    label: t("nav.item.raceCentre") },
        { to: "/resultater",     label: t("nav.item.results") },
        // #3102 etape 3: "Løb"-punktet udgik — /races er opløst (kalenderen bor
        // i Planlægnings-hubben, verdens-kataloget + de afsluttede løb i
        // Resultat-hubben) og ruten redirecter. Etape 2 holdt bevidst punktet i
        // live én etape ekstra; det her er etapen der opløser det.
        // #3104 etape C: Liga & rangliste (2.233 sessions) + Rytterrangliste
        // (478) + Global Rank (<245) er ét punkt med faner nu (Ranglister-hubben
        // på /standings; de to gamle ruter redirecter) — Resultater 6 → 4 punkter.
        { to: "/standings",      label: t("nav.item.rankings") },
        { to: "/seasons",        label: t("nav.item.seasons") },
      ],
    },
  ];
}

// #64: tæl ulæste notifikationer via head-count (ingen rows hentet) i stedet for
// at hente op til 9 rows og bruge .length — så badgen kan vise "9+" ved 10+ ulæste
// (før kappede limit(9) tællingen, så "9+"-grenen aldrig blev ramt).
async function fetchUnreadCount(userId) {
  const { count } = await supabase
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("is_read", false);
  return count || 0;
}

// #9514: tallet vises straks som på main; er beskeder samlet, rettes det bagefter,
// så en samlet linje tæller som én. Intet venter på kontaktens svar.
let unreadRefineSeq = 0;
function applyUnread(userId, raw, setUnread) {
  setUnread(raw);
  const seq = ++unreadRefineSeq;
  void countUnreadMessages(userId, raw).then((n) => {
    if (seq === unreadRefineSeq && n !== raw) setUnread(n);
  }).catch(() => {}); // catch-ok: uden svar står tallet som på main
}

// #4118/#3451: nav-prikkens kilde — ÉT let kald, ikke et N+1-opslag pr.
// tråd (se getForumUnreadStatus, backend/lib/forum.js). Fejl (netværk/401
// under en session-fornyelse) lader prikkens sidst kendte tilstand stå i
// stedet for at fejle synligt — samme ikke-kritisk-UI-filosofi som patch-
// notes-metaen ovenfor.
// #9369: altid et svar hentet efter kaldet (eller efter hændelsen); samtidige faner deler ét.
async function fetchForumUnread(headers, notBefore = Date.now()) {
  if (!API || !headers) return null;
  try {
    const res = await sharedApiFetch(`${API}/api/forum/unread-status`, { headers }, { name: "forum-unread", maxAgeMs: TAB_SHARE_MS.forumUnread, notBefore }, { source: "forum-unread" });
    if (!res.ok) return null; // dækker også limited/unauthorized
    return typeof res.data?.has_unread === "boolean" ? res.data.has_unread : null;
  } catch {
    return null;
  }
}

// #5673: nav-prikkens kilde for Roadmap — ét let kald (kun created_at,
// nyeste først, limit 1), uafhængig af session ligesom patch-notes-metaen
// ovenfor. Ikke et nyt endpoint: roadmap_items har allerede en offentlig
// SELECT-policy for approved=true rows (samme query RoadmapPage selv kører
// for hele listen). Fejl (netværk) lader prikkens sidst kendte tilstand stå
// i stedet for at fejle synligt — samme ikke-kritisk-UI-filosofi som forum-
// og patch-notes-prikkerne.
async function fetchLatestRoadmapDate() {
  try {
    // #6150: nyeste af roadmap-punkter og publicerede kendte fejl (Known issues-fanen).
    const latest = (query) => query.order("created_at", { ascending: false }).limit(1);
    const [items, issues] = await Promise.all([
      latest(supabase.from("roadmap_items").select("created_at").eq("approved", true).or(PUBLIC_ROADMAP_CATEGORY_FILTER)),
      latest(supabase.from("known_issues").select("created_at").eq("published", true)),
    ]);
    return latestRoadmapCreatedAt([...(items.error ? [] : items.data ?? []), ...(issues.error ? [] : issues.data ?? [])]);
  } catch {
    return null;
  }
}

function NavItem({ to, label, waiting, badge, beta, dot, dotLabel, dotLabelUrgent, onClick, location, badgeCounts, dotFlags, dotTones, exact, excludeQuery, excludePaths, title }) {
  const isActive = pathMatchesNavItem(location, { to, exact, excludeQuery, excludePaths });
  // #3521: badge-tallet er nu item-specifikt (Indbakke ≠ Transfers) — se
  // navBadges.js. resolveNavBadgeCount returnerer 0 for items uden badge: true.
  const badgeValue = resolveNavBadgeCount({ to, badge }, badgeCounts);
  const showBadge = badgeValue > 0;
  // #3811: ulæst-prik (Patch Notes) — samme item-specifikke opslags-recipe som
  // badge ovenfor, men boolean i stedet for tal (ingen "hvor mange", kun "nyt").
  const showDot = resolveNavDot({ to, dot }, dotFlags);
  // #4983: prikkens FARVE. "none" = ingen tone-nøgle for punktet → guld som før
  // (#3811's ulæst-prik er uændret). Gul/rød bruger de eksisterende
  // status-tokens, aldrig nye farver.
  const dotTone = resolveNavDotTone({ to, dot }, dotTones);
  const dotToneClass = dotTone === "none" ? "bg-cz-accent" : NAV_DOT_TONE_CLASS[dotTone];
  // Farve alene må ikke bære forskellen gul/rød (P8 + skærmlæsere): den
  // presserende tilstand har sin egen sr-only-tekst.
  const dotText = dotTone === "urgent" ? (dotLabelUrgent || dotLabel) : dotLabel;
  const icon = navIconElement(to); // #8816
  // #3102: Link, ikke NavLink. NavLink beregner selv aktiv-tilstand på et rent
  // prefix-match og sætter aria-current="page" ud fra DEN — den kender hverken
  // excludeQuery eller excludePaths. Med tre nav-items under /races-prefixet
  // (Løb · Holdudtagelse · Holdstrategi) annoncerede skærmlæsere derfor alle tre
  // som current page, selv om kun én var fremhævet visuelt. Vi ejer allerede
  // isActive her, så Link + vores eget aria-current er den ene sandhed.
  return (
    <Link to={to} state={to === "/finance" ? financeLinkState("menu") : undefined} onClick={onClick} title={title} aria-current={isActive ? "page" : undefined}
      className={`${waiting ? "invisible " : ""}group relative flex items-center justify-between mx-2 px-3 py-2 rounded-cz text-[13px] ${NAV_ITEM_TOUCH_9153} transition-all duration-150
        ${isActive
          ? "bg-cz-accent/12 text-cz-accent font-medium cursor-default"
          : "text-cz-sidebar-2 hover:text-cz-sidebar-1 hover:bg-cz-sidebar-hover"}`}>
      <span className="flex items-center gap-2.5 min-w-0">
        {/* #481 PR-2: gold bullet — active = solid gold, inactive = muted (lights up on hover). Decorative.
            #8816: bag kontakten afløses prikken af punktets stroke-ikon i tekstens farve. */}
        <span aria-hidden="true"
          className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors duration-150 ${icon ? "sentence:hidden" : ""}
            ${isActive ? "bg-cz-accent" : "bg-cz-sidebar-3 group-hover:bg-cz-sidebar-2"}`} />
        {icon}
        <span className="truncate">{label}</span>
        {/* #5404: "Beta" naar siden bag punktet ligger bag et flag i stadiet
            beta for denne viewer — se lib/featureStage.ts. */}
        {beta && <BetaBadge stage="beta" className="shrink-0" />}
      </span>
      {showBadge && (
        <span className="bg-cz-accent text-cz-on-accent text-3xs font-black px-1.5 py-0.5 rounded-full leading-none shrink-0 tabular-nums" title={dotText}>
          {formatNavBadgeCount(badgeValue)}
          {dotText && <span className="sr-only"> {dotText}</span>}
        </span>
      )}
      {/* #3811: ulæst-prik — bevidst en ren prik (ikke et tal, "hvor mange nye
          patch notes" er ikke en meningsfuld optælling for spilleren), samme
          guld som badgen ovenfor. Forsvinder når /patch-notes åbnes (Layout()). */}
      {showDot && (!showBadge || dotTone === "urgent") && (
        <span className="shrink-0" title={dotText}>
          <span aria-hidden="true" className={`block w-2 h-2 rounded-full ${dotToneClass}`} />
          {!showBadge && <span className="sr-only">{dotText}</span>}
        </span>
      )}
      {/* #481 PR-2: hover indicator — the wordmark's short thick accent-dash, scales
          in from the left on hover (inactive only; active needs no affordance). Decorative. */}
      {!isActive && (
        <span aria-hidden="true"
          className="pointer-events-none absolute left-3 bottom-1 h-0.5 w-5 rounded-full bg-cz-accent origin-left scale-x-0 transition-transform duration-200 ease-out group-hover:scale-x-100 motion-reduce:transition-none" />
      )}
    </Link>
  );
}

// #9153: Konto og hjælp er en foldbar gruppe som de andre (ejer 4/12).
export const ACCOUNT_GROUP_KEY = "konto";

// #9153: én overskrift for alle foldbare grupper, også den man står i.
// containsActive: gruppen rummer siden, men er lukket; navnet står så lysere.
function NavGroupHeader({ label, isOpen, onToggle, controlsId, signal, containsActive, signalLabel }) {
  const showSignal = !isOpen && signal && (signal.count > 0 || signal.dot);
  return (
    <button
      type="button"
      aria-expanded={Boolean(isOpen)}
      aria-controls={isOpen ? controlsId : undefined}
      onClick={onToggle}
      className={`w-full flex items-center justify-between gap-2 px-4 pt-4 pb-1 group ${NAV_GROUP_HEADER_8816}`}>
      <span className={`text-3xs font-bold uppercase tracking-[0.14em] ${containsActive && !isOpen ? "text-cz-sidebar-1" : "text-cz-sidebar-2"} group-hover:text-cz-sidebar-1 transition-colors ${SENTENCE_CASE} ${NAV_GROUP_LABEL_8816}`}>
        {label}
      </span>
      <span className="flex items-center gap-2 shrink-0">
        {showSignal && <NavGroupSignal signal={signal} label={signalLabel} />}
        <ChevronDownIcon aria-hidden="true" className={`w-3 h-3 text-cz-sidebar-3 group-hover:text-cz-sidebar-2 transition-all duration-200 ${isOpen ? "rotate-180" : ""}`} />
      </span>
    </button>
  );
}

function SidebarContent({ viewerId, onNav, navigate, team, balance, marketBalance, onlineCount, navGroups, bottomItems, openGroups, toggleGroup, activeGroupKey, newMenu, signOut, location, badgeCounts, dotFlags, dotTones, logoutLabel, loginLabel, isAnonymous, onOpenFeedback, contactLabel }) {
  const { t } = useTranslation("common");
  const header = useMenuHeader({ viewerId, team, balance, marketBalance });
  const proShown = header.pro ?? header.reservedPro; // #9181: pladsen holdes fri, til svaret er her
  // #9153 (ejer 4/12): søgefeltet står bag en lup og åbnes ved klik.
  const idPrefix = useId();
  const searchId = `${idPrefix}-search`;
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButtonRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
  const showSearch = newMenu && !isAnonymous;
  // Søgefeltet lukker, når spilleren skifter side (også via et menupunkt).
  const pathname = location?.pathname;
  useEffect(() => { setSearchOpen(false); }, [pathname]);
  function closeSearch() {
    setSearchOpen(false);
    searchButtonRef.current?.focus();
  }
  function groupSignal(items) {
    return summarizeGroupSignals(items.map((item) => ({
      count: resolveNavBadgeCount(item, badgeCounts),
      dot: resolveNavDot(item, dotFlags),
      tone: resolveNavDotTone(item, dotTones),
    })));
  }
  const navItemProps = { onClick: onNav, location, badgeCounts, dotFlags, dotTones };
  const bottomNavItems = bottomItems.map(item => <NavItem key={item.to} {...item} {...navItemProps} />);
  // #2602: Contact/feedback-indgang — samme sted som Help (bottom nav),
  // IKKE en flydende knap. Åbner FeedbackModal i stedet for at navigere,
  // derfor et rent button-element frem for NavItem (som altid er et Link).
  const contactButton = (
    <div className="mx-2">
      <button
        type="button"
        onClick={() => { onNav?.(); onOpenFeedback?.(); }}
        className={`group relative flex w-full items-center px-3 py-2 rounded-cz text-[13px] ${NAV_ITEM_TOUCH_9153} text-cz-sidebar-2 hover:text-cz-sidebar-1 hover:bg-cz-sidebar-hover transition-all duration-150`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full shrink-0 bg-cz-sidebar-3 group-hover:bg-cz-sidebar-2 transition-colors duration-150 sentence:hidden" />
          <EditIcon size={16} className="hidden sentence:block shrink-0" />
          <span className="truncate">{contactLabel}</span>
        </span>
      </button>
    </div>
  );
  const accountOpen = isGroupOpen(ACCOUNT_GROUP_KEY, openGroups);
  return (
    <div className="flex flex-col h-full">
      {/* Logo + team */}
      <button
        onClick={() => navigate("/dashboard")}
        aria-label="Cycling Zone"
        className="flex items-center px-4 py-6 border-b border-cz-sidebar-border w-full text-left hover:bg-cz-sidebar-hover transition-colors">
        {/* #671 Slice B: wordmark = primaer brand-mark (BRAND_BRIEF). Det redundante
            CZ-monogram er fjernet — monogram + wordmark + team-navn var tre identitets-
            elementer i samme hjoerne. Sidebar-canvas altid navy → forceDark wordmark.
            #2181: holdnavnet er fjernet fra dette hjørne (det står andre steder på
            siden). Ejer-godkendt variant A (18/8): wordmarket fylder headeren i
            stedet for kun at sidde i hjørnet — skaleret til kolonnens fulde
            indholdsbredde (w-full/h-auto, ikke den gamle faste h-5) minus normal
            kant-padding (~3x tidligere størrelse), venstrestillet så det flugter
            med nav-punkternes indryk, med ekstra lodret luft (py-6) så headeren
            får vægt. Bredere nav-header/IA-restructure spores i #1027. */}
        <div className="w-full min-w-0">
          <Wordmark forceDark className="w-full h-auto" alt="" />
          {/* Founder-badge er permanent status, selv efter subscription-udløb (#1903);
              plain Pro-badge kræver stadig aktiv Pro. */}
          {proShown && (
            <div className={header.pro ? "mt-2" : "invisible mt-2"}>
              <ProBadge isFounder={proShown === "founder"} />
            </div>
          )}
        </div>
      </button>

      {/* Balance — guard mod undefined (jf. #446 bootstrap-race) */}
      <SidebarBalance header={header} marketBalance={marketBalance} division={team?.division} />

      {/* Online indicator. #9153 (ejer 4/12): lupen til søgningen står i samme
          række til højre, så søgefeltet kun fylder, når man har åbnet det. */}
      {(onlineCount > 0 || showSearch || !isAnonymous) && (
        <div className={`px-4 border-b border-cz-sidebar-border ${showSearch ? "py-1 flex items-center justify-between gap-2" : "py-2"}`}>
          {onlineCount > 0 || !showSearch ? (
            <span className={`${onlineCount > 0 ? "" : "invisible "}inline-flex items-center gap-1.5`}>
              <span className="w-1.5 h-1.5 rounded-full bg-cz-success" />
              <span className="text-cz-sidebar-2 text-3xs">{onlineCount > 0 ? t("sidebar.onlineNow", { count: onlineCount }) : "\u00a0"}</span>
            </span>
          ) : <span />}
          {showSearch && (
            <button
              ref={searchButtonRef}
              type="button"
              onClick={() => setSearchOpen((open) => !open)}
              aria-expanded={searchOpen}
              aria-controls={searchOpen ? searchId : undefined}
              aria-label={t("sidebar.searchOpen")}
              title={searchOpen ? t("sidebar.searchClose") : t("sidebar.searchOpen")}
              className={`-me-2 grid min-h-9 min-w-9 pointer-coarse:min-h-11 pointer-coarse:min-w-11 shrink-0 place-items-center rounded-cz transition-colors hover:bg-cz-sidebar-hover hover:text-cz-sidebar-1 ${searchOpen ? "text-cz-sidebar-1 bg-cz-sidebar-hover" : "text-cz-sidebar-2"}`}>
              <SearchIcon size={16} />
            </button>
          )}
        </div>
      )}

      <nav className="flex-1 overflow-x-hidden overflow-y-auto py-2">
        {showSearch && searchOpen && (
          <div id={searchId}>
            <Suspense fallback={null}>
              <SidebarSearch
                onNavigate={() => { setSearchOpen(false); onNav?.(); }}
                onClose={closeSearch} />
            </Suspense>
          </div>
        )}
        {navGroups.map(group => {
          // #9153: alle grupper kan foldes, også den man står i (ejer 4/12).
          const isOpen = isGroupOpen(group.key, openGroups);
          const listId = `${idPrefix}-${group.key}`;
          return (
            <div key={group.key} className="mb-1">
              <NavGroupHeader
                label={group.label}
                isOpen={isOpen}
                onToggle={() => toggleGroup(group.key)}
                controlsId={listId}
                signal={newMenu ? groupSignal(group.items) : null}
                signalLabel={t("a11y.navGroupHasNews")}
                containsActive={newMenu && group.key === activeGroupKey} />
              {isOpen && (
                <div id={listId} className="py-0.5">
                  {group.items.map(item => (
                    <NavItem key={item.to} {...item} {...navItemProps} />
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {/* Bottom nav items */}
        <div className="h-px bg-cz-sidebar-border my-3 mx-4" />
        {newMenu ? (
          <div className="mb-1">
            <NavGroupHeader
              label={t("nav.group.accountHelp")}
              isOpen={accountOpen}
              onToggle={() => toggleGroup(ACCOUNT_GROUP_KEY)}
              controlsId={`${idPrefix}-${ACCOUNT_GROUP_KEY}`}
              signal={groupSignal(bottomItems)}
              signalLabel={t("a11y.navGroupHasNews")}
              containsActive={activeGroupKey === ACCOUNT_GROUP_KEY} />
            {accountOpen && (
              <div id={`${idPrefix}-${ACCOUNT_GROUP_KEY}`} className="py-0.5">
                {bottomNavItems}
                {contactButton}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="px-4 pt-4 pb-1">
              <span className={`text-3xs font-bold uppercase tracking-[0.14em] text-cz-sidebar-2 ${SENTENCE_CASE}`}>
                {t("nav.group.accountHelp")}
              </span>
            </div>
            {bottomNavItems}
            {contactButton}
          </>
        )}

        {/* #679: fast Discord-join-link mod community-serveren (ekstern). */}
        <DiscordJoinLink variant="sidebar" label={t("sidebar.joinDiscord")} onClick={onNav} className="mt-1" />
      </nav>

      {/* Footer */}
      <div className="border-t border-cz-sidebar-border px-4 py-3 flex items-center justify-between gap-2">
        {/* #7500: anonyme besøgende på offentlige sider ser et login-link i stedet for "Log ud". */}
        {isAnonymous ? (
          <Link
            to="/login"
            onClick={onNav}
            className="inline-flex items-center gap-1 text-2xs text-cz-sidebar-2 hover:text-cz-sidebar-1 transition-colors">
            <ChevronLeftIcon aria-hidden="true" className="w-3 h-3" /> {loginLabel}
          </Link>
        ) : (
          <button
            onClick={signOut}
            className="inline-flex items-center gap-1 text-2xs text-cz-sidebar-2 hover:text-cz-sidebar-1 transition-colors">
            <ChevronLeftIcon aria-hidden="true" className="w-3 h-3" /> {logoutLabel}
          </button>
        )}
        <div className="flex items-center gap-1">
          {/* #427/#5130: ikon-only Discord-link i footer-raekken — den mobile
              topbar (nedenfor) baerer KUN wordmarket, saa CTA'en lever her og
              i nav'ets fulde DiscordJoinLink (linje ovenfor) i stedet. */}
          <DiscordJoinLink variant="icon" label={t("sidebar.joinDiscord")} onClick={onNav} />
          <LanguageSwitcher surface="sidebar" />
        </div>
      </div>
    </div>
  );
}

/** @param {{ viewerId?: string }} [props] */
export default function Layout({ viewerId } = {}) {
  const { t } = useTranslation("common");
  const [signOutError, setSignOutError] = useState(false); // #9504
  const dismissSignOutError = useCallback(() => setSignOutError(false), []);
  const navigate = useNavigate();
  const location = useLocation();
  const [session, setSession]               = useState(/** @type {import("@supabase/supabase-js").Session | null} */ (null));
  const [team, setTeam]                     = useState(null);
  const [balance, setBalance]               = useState(null);
  // #8357: én kilde. Sidemenuen viser den delte holdsaldo (samme som dashboard og
  // auktioner); Layouts egen læsning bruges kun, til den delte er hentet.
  const marketBalance = useMarketBalance(balance);
  const [unread, setUnread]   = useState(0);
  // #3811: ulæst-prik ved "Patch Notes" — patchNotesLatestDate er nyeste patch-
  // dato (fra den lette patch-notes-meta.json), patchNotesUnread er den afledte
  // boolean NavItem viser prikken ud fra. Se effekten nederst i komponenten.
  const [patchNotesMeta, setPatchNotesMeta]             = useState(null); // #8049: {version, date, seenKey}
  const [patchNotesUnread, setPatchNotesUnread]         = useState(false);
  // #5673: samme prik-recipe, men nyeste dato kommer fra roadmap_items
  // (Supabase, offentligt læsbar — se fetchLatestRoadmapDate nedenfor) i
  // stedet for den statiske patch-notes-meta.json.
  const [roadmapLatestDate, setRoadmapLatestDate]       = useState(null);
  const [roadmapUnread, setRoadmapUnread]               = useState(false);
  const [seenSync, setSeenSync]                         = useState(0); // #6515: bumpes naar brugerens markoerer er flettet ind
  // #4118/#3451: gul prik ved "Forum" i navigationen — samme prik-recipe som
  // Patch Notes, men serverdrevet (forumUnread kommer fra
  // GET /api/forum/unread-status, ikke en lokal dato-sammenligning).
  const [forumUnread, setForumUnread]                   = useState(false);
  // #3034: role kommer fra den delte UserProfileProvider (ét Supabase-kald pr.
  // session) i stedet for Layouts eget `.from("users").select("role, username")`.
  const { profile } = useUserProfile();
  const isAdmin = profile?.role === "admin";
  const [isOwner, setIsOwner]               = useState(false); // #3750 ejer-only-menupunkter
  const [mobileOpen, setMobileOpen]         = useState(false);
  const [feedbackOpen, setFeedbackOpen]     = useState(false);
  const [openGroups, setOpenGroups]         = useState({});
  const [onlineCount, setOnlineCount]       = useState(0);
  const [teamLoaded, setTeamLoaded]         = useState(false);
  // Mens holdet ikke kan læses, ville siderne vise "intet" som en kendsgerning.
  const [teamUnknown, setTeamUnknown]       = useState(false);
  // #2068: fallback-værdier til SetupWizardModal hvis auto-bootstrap (nedenfor)
  // ikke kan fuldføre stille (fx holdnavnet blev taget i mellemtiden) — modalen
  // skal så starte forudfyldt med det spilleren skrev ved signup, ikke tomt.
  const [setupPrefill, setSetupPrefill]     = useState({ teamName: "", managerName: "" });
  // Init fra cache (#1792-klasse): vis akademiet med det samme hvis brugeren har
  // set det før, så et forbigående fetch-hikke ikke skjuler et fungerende akademi.
  const academyViewer = viewerId;
  const academyProfile = /** @type {{ role?: string | null, is_beta_tester?: boolean | null } | null} */ (profile);
  const [legacyAcademyEnabled] = useState(() => Boolean(readCachedAcademyNav()));
  const [legacyAcademyViewer, setLegacyAcademyViewer] = useState(() => academyViewer ?? null);
  const [academyMenu, setAcademyMenu] = useState(/** @type {{ viewer: string, visible: boolean } | null} */ (null));
  const academyEnabled = academyMenu && academyMenu.viewer === academyViewer
    ? academyMenu.visible
    : academyViewer
      ? readCachedAcademyNav(academyViewer) ?? (academyViewer === legacyAcademyViewer && legacyAcademyEnabled)
      : false;
  // #1441 A3: Klub-nav gater på API'ets `enabled` (403 facilities_disabled →
  // false), samme flag-kilde som selve /klub-siden. Skjult i prod indtil ejer-flip.
  const { enabled: facilitiesEnabled } = useFacilities();
  // #2244 Fase 3: Scouting-central-nav gater på scout_system_enabled (kill-switch,
  // ikke beta-gate) — samme flag /api/scouting/me rapporterer til siden selv.
  const { enabled: scoutSystemEnabled } = useScoutingCentral();
  // #5519: U23 team- og Junior team-menupunkterne. Kontakten hentes via den
  // delte display-flags-hentning (samme kald som rating-kontakten).
  useYouthSquadPagesSync();
  const youthSquadPagesEnabled = useYouthSquadPages();
  // #5404: off|beta|on pr. spiller-synlig kontakt (lib/featureStage.ts) —
  // KUN til Beta-badgen, ikke til at gate synlighed (den mekanik er uændret).
  const [flagStages, setFlagStages] = useState({});
  const patchNotesLatestDate = pickPatchNotesMarker(patchNotesMeta, /** @type {Record<string, string>} */ (flagStages).patch_notes_v2_8049); // #8049
  const boardMandateBeta = isBetaStage(flagStages.board_mandate_model_enabled);
  // #8725 · #9156: indtil stadierne er hentet, gælder enhedens sidst kendte svar,
  // så den gamle menu ikke tegnes først og skiftes ud med den nye (menuen hoppede).
  const [cachedSentenceCase] = useState(() => readCachedSentenceCase());
  const sentenceCaseOn = resolveSentenceCase(flagStages, cachedSentenceCase);
  const shortcutsOn = isKeyboardShortcutsOn(/** @type {Record<string, string>} */ (flagStages)[KEYBOARD_SHORTCUTS_FLAG_KEY]); // #6915
  useEffect(() => {
    if (Object.keys(flagStages).length === 0) return; // ikke hentet endnu, eller fejlet: behold det huskede
    if (!session) return; // logget ud: overskriv ikke en beta-testers huskede svar
    writeCachedSentenceCase(isSentenceCaseOn(flagStages[SENTENCE_CASE_FLAG_KEY]));
    writeCachedPhoneNav(isPhoneNavOn(flagStages[PHONE_NAV_FLAG_KEY]), viewerId); // #9465
  }, [flagStages, session, viewerId]);
  // useLayoutEffect: attributten skal stå på <html>, før browseren tegner første gang.
  useLayoutEffect(() => {
    applySentenceCase(sentenceCaseOn);
    // Fjern attributten når Layout unmountes (fx log ud → /login), så beta-stilen ikke hænger ved.
    return () => applySentenceCase(false);
  }, [sentenceCaseOn]);
  // #9465: telefonens navigation, trin 1. Det huskede svar bruges, til kontakten er hentet (#9156).
  const [cachedPhoneNav] = useState(() => readCachedPhoneNav(viewerId));
  const phoneNavOn = resolvePhoneNav(flagStages, cachedPhoneNav);
  const closePhoneMenu = useCallback(() => setMobileOpen(false), []);
  useEffect(() => {
    // Menuen hentes på forhånd på telefonen, så første tryk åbner den uden ventetid.
    if (phoneNavOn && !window.matchMedia(DESKTOP_NAV_QUERY).matches) void preloadPhoneMenu();
  }, [phoneNavOn]);
  // #8009: hent Træning eller udtagelsen, når spilleren er på vej til den.
  useEffect(() => listenForPageIntent(document), []);
  // #3102 etape 3: peak_planner-nav-gaten (usePlanner) udgik — Formplan er en
  // fane i Planlægnings-hubben, og fanen selv viser tom-staten ved kill-switch.
  const isWideContent = WIDE_CONTENT_ROUTES.has(location.pathname);
  // #3521: Transfers-menupunktets badge — ubesvarede indgående tilbud. Samme
  // kanoniske kilde som Indbakkens "Skal handles"-fane (useActionSummary →
  // /api/inbox/pending), IKKE en ny beregning; hooket polyfetcher + realtime-
  // opdaterer sig selv (useRealtimeRefetch), så badgen forsvinder automatisk
  // når alle tilbud er besvaret uden ekstra wiring her.
  const { pending: pendingActions, confirmed: actionsConfirmed } = useActionSummary();
  const badgeCounts = buildNavBadgeCounts({ unread, pendingOffersCount: pendingActions.counts.total });
  useAppBadge(actionsConfirmed ? pendingActions.counts.total : null); // #8784: app-ikonets tal = "Skal handles"
  // #4983: den synlige paamindelse foer udtagelsesfristen. Read-only og
  // fail-safe: uden svar er tonen "none", og navigationen ser ud som foer.
  const { reminder: selectionReminder } = useSelectionReminder();

  // #6343: ét kald i stedet for presence + online-count. Presence-svaret bærer
  // online-tallet; mangler feltet (gammel backend under deploy) falder vi
  // tilbage til /api/online-count som før. Kalderen har allerede et token (h).
  // #5242: apiFetch afleverer et 401 direkte til networkErrorGuards.
  async function sendPresence(h, source) {
    if (!API) return;
    try {
      // #9369: kun en ny side må bruge en anden fanes svar. Vender spilleren tilbage til fanen, hentes tallet straks.
      const notBefore = source === "heartbeat" ? Date.now() : 0;
      const res = await sharedApiFetch(`${API}/api/presence`, { method: "POST", headers: h }, { name: "presence", maxAgeMs: TAB_SHARE_MS.presence, notBefore }, { source });
      if (!res.ok || res.limited || res.unauthorized) return;
      const count = readOnlineCountFromPresence(res.data);
      if (count !== null) { setOnlineCount(count); return; }
      const fallback = await apiFetch(`${API}/api/online-count`, { headers: h }, { source: "online-count" });
      // #4351: en 401/429/5xx må ikke læses som "0 online"; behold sidst kendte tal.
      if (!fallback.ok || fallback.limited || fallback.unauthorized) return;
      setOnlineCount(fallback.data.count || 0);
    } catch (e) { console.error(`${source}:`, e); }
  }

  useEffect(() => {
    // #9153: bag kontakten foldes den aktive gruppe ud i effekten længere nede,
    // kun når spilleren kommer ind i en ny gruppe, så den kan lukkes.
    if (sentenceCaseOn) return;
    const groups = buildNavGroups(t, academyEnabled, facilitiesEnabled, scoutSystemEnabled, youthSquadPagesEnabled, boardMandateBeta);
    if (isAdmin) groups.push(buildAdminGroup(t, isOwner));
    // #3104: /managers/-fallbacken der åbnede Klubhus er udgået sammen med
    // flytningen — Min Managerprofil bor nu i bund-menuen, som ikke er en
    // foldbar gruppe, så der er ingen gruppe at åbne for den rute længere.
    const activeGroup = groups.find(g => g.items.some(i => pathMatchesNavItem(location, i)));
    if (activeGroup) setOpenGroups(prev => ({ ...prev, [activeGroup.key]: true }));
  }, [location, isAdmin, isOwner, t, academyEnabled, facilitiesEnabled, scoutSystemEnabled, youthSquadPagesEnabled, boardMandateBeta, sentenceCaseOn]);

  // #7009: mobilmenuen lukker KUN ved navigation. Før lå lukningen i effekten ovenfor,
  // så den også lukkede, når sprog, admin-status eller feature-flag landede asynkront
  // lige efter at spilleren havde åbnet menuen (den smækkede i af sig selv).
  useEffect(() => {
    setMobileOpen(false);
  }, [location]);

  // #5404: éen hentning pr. session (loadFeatureFlagStages deler løftet med
  // andre samtidige kaldere, se lib/featureStage.ts) — kun til Beta-badgen.
  // #8725: også uden session, så offentlige Layout-sider (/help, /rules, /patch-notes,
  // /roadmap) får kontakternes stadie; loaderen læser de anonyme flag selv.
  useEffect(() => {
    let cancelled = false;
    loadFeatureFlagStages().then((stages) => { if (!cancelled) setFlagStages(stages); });
    return () => { cancelled = true; };
  }, [session]);

  // #3034: ejer-check afhænger af `isAdmin`, som nu kommer asynkront fra den
  // delte UserProfileProvider i stedet for at blive afgjort synkront inde i
  // mount-effekten nedenfor (som tidligere gjorde sit eget role-opslag). Egen
  // effekt, keyed på isAdmin+session, så check'et stadig kun kører når begge
  // er kendt (uanset hvilken der bliver klar sidst).
  useEffect(() => {
    if (!isAdmin || !session) { setIsOwner(false); return; }
    let cancelled = false;
    (async () => {
      // #3750: kun ejeren (OWNER_USER_IDS) ser ejer-only-punkter. Fail-closed: fejl ⇒ skjult.
      try {
        const r = await apiFetch(`${API}/api/admin/owner-check`, { headers: { Authorization: `Bearer ${session.access_token}` } }, { source: "owner-check" });
        const d = r.ok ? r.data : null; // dækker også limited/unauthorized
        if (!cancelled) setIsOwner(Boolean(d?.isOwner));
      } catch {
        // best-effort: ejer-check er kun menu-synlighed; backend håndhæver selve gaten.
        if (!cancelled) setIsOwner(false);
      }
    })();
    return () => { cancelled = true; };
  }, [isAdmin, session]);

  useEffect(() => {
    let unmounted = false;
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (!session) return;
      setLegacyAcademyViewer((viewer) => viewer ?? session.user.id);
      setAccountFloor(session.user.created_at); // #8968
      setSeenSync((n) => n + 1); // genberegn prikkerne med gulvet
      setSession(session);

      // Holdet hentes for sig selv: fejler opslaget, prøves det igen, mens resten af menuen går videre.
      let failed = false;
      void readOwnTeam(
        () => supabase.from("teams").select("id, name, balance, division, manager_name").eq("user_id", session.user.id).maybeSingle(),
        () => unmounted,
        (errors) => { failed = true; if (errors >= ERRORS_BEFORE_MESSAGE) setTeamUnknown(true); void leaveIfSessionLost(() => !unmounted); },
      ).then((teamData) => {
        if (teamData === undefined) return;
        if (failed) { setTeamUnknown(false); refreshMarketBalance(); } // siden hentes forfra med holdet
        if (teamData) {
          rememberAccountOnDevice();
          setTeam(teamData);
          setBalance(teamData.balance);
        } else {
          // #8940: holdet oprettes nu af TeamReadyGate (App.jsx), FØR Layout
          // monteres, så siderne og Layouts egne hooks (Klub/Scouting-nav m.fl.)
          // aldrig kører uden hold, og #2102's hårde reload er væk. Når vi alligevel
          // står her uden hold (fx holdrækken blev slettet), vises SetupWizard
          // forudfyldt fra signup-metadata som før.
          const meta = session.user.user_metadata || {};
          setSetupPrefill({
            teamName: (meta.team_name || "").trim(),
            managerName: (meta.manager_name || "").trim(),
          });
        }
        setTeamLoaded(true);
      });
      applyUnread(session.user.id, await fetchUnreadCount(session.user.id), setUnread);

      if (!API) { console.error("VITE_API_URL is not set — presence/streak calls skipped"); return; }
      const h = await authHeaders();
      // #4347/#4348: resten af effekten er fire kald der alle kræver et token.
      // Uden session ville de før ryge afsted med "Bearer undefined" og alle
      // fire returnere 401.
      if (!h) return;
      fetchForumUnread(h).then((hasUnread) => { if (hasUnread != null) setForumUnread(hasUnread); });
      // #5242: 401 håndteres nu centralt af apiFetch->networkErrorGuards
      // (afløser den lokale expireSessionIfRejected, #5233 fund 2).
      sendPresence(h, "presence");
      // Login-streak power-mekanik fjernet (#1139) — ingen daglig login-tvang.
      // Achievements-check kører fortsat (kosmetiske unlocks), uafhængigt af streak.
      sharedApiFetch(`${API}/api/achievements/check`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ context: "team_update", data: {} }),
      }, { name: "achievements-team-update", maxAgeMs: TAB_SHARE_MS.achievements }).catch(() => {});
    });
    return () => { unmounted = true; };
  }, []);

  useEffect(() => {
    if (!academyViewer) return;
    let active = true;
    void authHeaders({ json: false }).then(async (headers) => {
      if (!headers || !active) return;
      const visible = await readAcademyMenuVisibility(headers);
      if (active && visible !== null) {
        writeCachedAcademyNav(visible, academyViewer);
        setAcademyMenu({ viewer: academyViewer, visible });
      }
    }).catch((error) => console.error("academy visibility read failed:", error));
    return () => { active = false; };
  }, [academyViewer, academyProfile?.role, academyProfile?.is_beta_tester]);

  useEffect(() => {
    if (!session) return;
    // #4010: subscribeAuthedChannel sætter realtime-token'et eksplicit før
    // subscribe(). Session-tjekket ovenfor er ikke nok i sig selv — supabase-js
    // slår selv token op og falder tilbage til api-nøglen hvis opslaget kommer
    // tomt tilbage midt i auth-init.
    return subscribeAuthedChannel("layout-notifs-v2", channel =>
      channel.on("postgres_changes", { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${session.user.id}` },
        async (payload) => {
          // #6181: et laast salg eller en refusion giver en NY besked, ikke en ny saldo. "Markeret som laest" aendrer intet laast.
          if (payload?.eventType === "INSERT") {
            window.dispatchEvent(new Event(LOCKED_SALES_REFRESH_EVENT));
            refreshMarketBalance();
          }
          applyUnread(session.user.id, await fetchUnreadCount(session.user.id), setUnread);
          const { data: t } = await supabase.from("teams").select("balance").eq("user_id", session.user.id).maybeSingle();
          if (t) setBalance(t.balance);
        })
    );
  }, [session]);

  // #4118/#3451: forum_posts/forum_replies har allerede en SELECT-policy
  // udelukkende for Realtime (#3199) — genbruges her til at genberegne
  // nav-prikken hurtigt (i stedet for at vente op til 60s på heartbeatet
  // nedenfor) når NOGEN poster/svarer, ikke kun requesterens egen aktivitet.
  useEffect(() => {
    if (!session) return;
    return subscribeAuthedChannel("layout-forum-unread", channel => {
      const refetch = async () => {
        const changedAt = Date.now();
        const h = await authHeaders();
        if (!h) return;
        const hasUnread = await fetchForumUnread(h, changedAt);
        if (hasUnread != null) setForumUnread(hasUnread);
      };
      return channel
        .on("postgres_changes", { event: "*", schema: "public", table: "forum_posts" }, refetch)
        .on("postgres_changes", { event: "*", schema: "public", table: "forum_replies" }, refetch);
    });
  }, [session]);

  // #4118/#3451: ForumPostPage markerer tråden læst server-side ved åbning
  // (GET /api/forum/posts/:id) — window-event så prikken forsvinder MED DET
  // SAMME i stedet for at vente på næste heartbeat/realtime-tick, samme
  // event-i-stedet-for-prop-drilling-mønster som "cz:notif-deleted".
  useEffect(() => {
    if (!session) return;
    async function handleForumRead() {
      const readAt = Date.now();
      const h = await authHeaders();
      if (!h) return;
      const hasUnread = await fetchForumUnread(h, readAt);
      if (hasUnread != null) setForumUnread(hasUnread);
    }
    window.addEventListener("cz:forum-thread-read", handleForumRead);
    return () => window.removeEventListener("cz:forum-thread-read", handleForumRead);
  }, [session]);

  // Supabase DELETE-events mangler user_id i payload uden REPLICA IDENTITY FULL — lyt på window-event i stedet.
  // #6473: samme kilde dækker mark-read/mark-all, andre faner (BroadcastChannel) og at
  // fanen bliver synlig/fokuseret igen — en død Realtime-kanal efterlod ellers tælleren.
  useEffect(() => {
    if (!session) return;
    return subscribeUnreadSync(async () => {
      applyUnread(session.user.id, await fetchUnreadCount(session.user.id), setUnread);
    });
  }, [session]);

  // #3811: henter kun den lette patch-notes-meta.json (ikke hele changelog'en) —
  // uafhængig af session, statisk asset, ingen auth nødvendig. Fejl (netværk/404
  // i et miljø uden build-emittet asset) lader prikken forblive skjult i stedet
  // for at fejle synligt — den er ikke-kritisk UI.
  useEffect(() => {
    let active = true;
    loadPatchNotesMeta()
      .then((meta) => { if (active && meta?.date) setPatchNotesMeta(meta); })
      .catch(() => { /* netværksfejl: prikken forbliver skjult */ });
    return () => { active = false; };
  }, []);

  // #3811: markér som læst med det samme /patch-notes åbnes (ingen genindlæsning
  // krævet) + genberegn ulæst-status hver gang nyeste dato bliver kendt ELLER
  // ruten skifter. Samme localStorage-nøgle som PatchNotesPage.jsx's egen
  // mark-as-read-effekt (LAST_SEEN_KEY i lib/patchNotesUnread.js), så de to
  // aldrig kan komme ud af sync.
  useEffect(() => {
    if (!patchNotesLatestDate) return;
    if (location.pathname.startsWith("/patch-notes")) {
      writeLastSeenPatchNotes(patchNotesLatestDate);
      setPatchNotesUnread(false);
    } else {
      setPatchNotesUnread(isPatchNotesUnread(patchNotesLatestDate, readLastSeenPatchNotes()));
    }
  }, [patchNotesLatestDate, location.pathname, seenSync]);

  // #6515: hent brugerens "sidst set" fra serveren (venter aldrig; fejl = lokal kopi som foer).
  useEffect(() => {
    if (!session) return;
    let active = true;
    syncSeenMarkers().then((changed) => { if (active && changed) setSeenSync((n) => n + 1); });
    return () => { active = false; };
  }, [session]);

  // #5673: henter kun `created_at` for det nyeste roadmap-punkt (ikke hele
  // listen — den fulde items-hentning bor i RoadmapPage.jsx), uafhængig af
  // session ligesom patch-notes-metaen ovenfor.
  useEffect(() => {
    let active = true;
    fetchLatestRoadmapDate().then((date) => {
      if (active && date) setRoadmapLatestDate(date);
    });
    return () => { active = false; };
  }, []);

  // #5673 (reviewer-fund, rettet 25/9): Layout skriver IKKE længere
  // lastSeenRoadmap selv — RoadmapPage.jsx er eneste skriver (dens egen
  // items-effekt, se roadmapUnread.ts). Årsag: Layout er forælder til den
  // lazy-loadede RoadmapPage (App.jsx: `lazy(() => import(...))`, desuden
  // bag <I18nReadyGate>), så denne effekt kunne fyre og skrive nyeste dato
  // FØR RoadmapPage's chunk overhovedet var hentet — dvs. før dens
  // `lastSeenBeforeVisit`-snapshot (useState-initializer ved mount) nåede at
  // læse den GAMLE værdi. Resultatet var, at snapshottet allerede så
  // "opdateret" ud, så prikken på det enkelte punkt aldrig viste sig ved
  // navigation i appen (og tilfældigt ved direkte indlæsning, alt efter om
  // chunk+fetch eller denne effekt vandt kapløbet). Layout genberegner nu
  // kun nav-prikkens synlige tilstand ud fra hvad der allerede står i
  // localStorage — den skriver aldrig til nøglen.
  useEffect(() => {
    if (!roadmapLatestDate) return;
    if (location.pathname.startsWith("/roadmap")) {
      setRoadmapUnread(false);
    } else {
      setRoadmapUnread(isRoadmapUnread(roadmapLatestDate, readLastSeenRoadmap()));
    }
  }, [roadmapLatestDate, location.pathname, seenSync]);

  useEffect(() => {
    if (!session) return;
    // #6343: pauser i skjulte faner, ét kald straks når fanen bliver synlig.
    return startPresenceHeartbeat({ doc: document, tick: async () => {
      if (!API) return;
      const h = await authHeaders();
      // #4347: DEN HER var kilden til 401-støjen i Railway-loggen. Når sessionen
      // dør, bliver `session`-state hængende (intet her rydder den), så
      // intervallet kørte videre og sendte "Bearer undefined" hvert 60. sekund
      // indtil fanen blev lukket. Nu holder det op af sig selv.
      //
      // #4350 lukkede den anden halvdel: her ER der et token, men serveren kan
      // afvise det. Uden svar-tjekket nedenfor kørte intervallet videre mod en
      // død session i det uendelige, og fanen så indlogget ud med frosne tal.
      if (!h) return;
      // #5242: 401 håndteres nu centralt af apiFetch->networkErrorGuards
      // (afløser den lokale expireSessionIfRejected, #5233 fund 2).
      sendPresence(h, "heartbeat");
    } });
  }, [session]);

  // #3012/#9504: svarer serveren ikke, returnerer auth-js { error } og BEHOLDER sessionen på enheden (den
  // globale udlogning). Spilleren har bedt om at logge ud, så enheden logges da ud lokalt, hvad der ikke
  // kræver netværk. Fejlen meldes stadig. Er sessionen der alligevel, bliver spilleren på siden, og et ja
  // til at forlade ugemte ændringer gælder ikke længere.
  async function signOut() {
    if (!confirmLeave()) return; // #9504: spørg, mens et nej stadig kan beholde sessionen
    setSignOutError(false);
    // #6590: slet enhedens push-abonnement foer sessionen forsvinder (hoejst 1,5 s).
    await import("../pwa/push/pushApi.ts").then((m) => m.forgetPushOnThisDevice()).catch(() => {});
    clearAccountFloor(); // #8968
    clearDashboardReserveHints(); // #9181
    const { error } = await supabase.auth.signOut().catch((err) => ({ error: err }));
    if (error) {
      reportActionFailure("auth_sign_out", { reason: error.message });
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
      // Kan enheden ikke bekræfte, at sessionen er væk, er spilleren stadig logget ind: ja'et glemmes, og fejlen vises.
      const stillIn = await supabase.auth.getSession().then(({ data }) => !!data?.session, () => true);
      if (stillIn) {
        forgetLeave();
        setSignOutError(true);
        return;
      }
    }
    navigate("/login");
  }

  function toggleGroup(key) {
    setOpenGroups(prev => ({ ...prev, [key]: !prev[key] }));
  }

  function handleSetupComplete(updatedTeam) {
    setTeam(updatedTeam);
    setBalance(updatedTeam.balance);
  }

  const builtGroups = buildNavGroups(t, academyEnabled, facilitiesEnabled, scoutSystemEnabled, youthSquadPagesEnabled, boardMandateBeta);
  // #9007 (ejer 3/12): bag kontakten står Planlægning i Klubhus under Juniorhold.
  const baseGroups = sentenceCaseOn ? movePlanningIntoClubhouse(builtGroups) : builtGroups;
  const navGroups = isAdmin ? [...baseGroups, buildAdminGroup(t, isOwner)] : baseGroups;
  // #9181: pladsen holdes kun fri, til holdet er hentet. Har spilleren intet hold, slippes den.
  const waitingFor = team || !teamLoaded ? viewerId : undefined;
  const bottomItems = buildBottomItems(t, team, waitingFor);
  // #8816/#9153: gruppen med siden man står på; Konto og hjælp tæller med bag kontakten.
  const activeGroupKey = navGroups.find(g => g.items.some(i => pathMatchesNavItem(location, i)))?.key
    ?? (sentenceCaseOn && bottomItems.some(i => pathMatchesNavItem(location, i)) ? ACCOUNT_GROUP_KEY : null);
  // #9153 (ejer 4/12): alle grupper er lukket ved indlæsning, ligesom i den gamle
  // menu, og gruppen foldes ud, når spilleren kommer ind i den. Den kan lukkes igen.
  useEffect(() => {
    if (sentenceCaseOn) setOpenGroups(prev => openActiveGroup(prev, activeGroupKey));
  }, [sentenceCaseOn, activeGroupKey]);

  const needsSetup = teamLoaded && !team?.manager_name;
  // #3811: ulæst-prik-flag pr. `to` — samme recipe som badgeCounts ovenfor.
  // #4118/#3451: forum-prikken lever uden for buildNavDotFlags (den er
  // patch-notes-specifik og lokalt drevet) — samme kort, egen nøgle.
  const dotFlags = {
    ...buildNavDotFlags({ patchNotesUnread }),
    "/forum": forumUnread,
    // #5673: samme prik-recipe som Patch Notes/Forum — se roadmapUnread-
    // effekterne + fetchLatestRoadmapDate ovenfor.
    "/roadmap": roadmapUnread,
    // #4983: prikken ved Planlægning tændes af serverens påmindelse. "none"
    // (ingen manglende trup, eller spilleren har slået den fra) = ingen prik.
    "/planning": selectionReminder.tone !== "none",
  };
  // #4983: samme kort-recipe, men tonen (gul/rød) i stedet for kun "vis den".
  const dotTones = { "/planning": selectionReminder.tone };
  const sidebarProps = {
    viewerId: waitingFor, navigate, team, balance, marketBalance, onlineCount, navGroups, bottomItems, openGroups, toggleGroup, signOut, location,
    badgeCounts: sentenceCaseOn ? { ...badgeCounts, "/planning": selectionReminder.count } : badgeCounts,
    dotFlags, dotTones,
    activeGroupKey, newMenu: sentenceCaseOn, // #8816/#9153
    logoutLabel: t("nav.item.logout"),
    loginLabel: t("landing:nav.login"),
    isAnonymous: !session && !viewerId, // #9181: spilleren er kendt fra start, så rækken med søgning er der straks
    onOpenFeedback: () => setFeedbackOpen(true),
    contactLabel: t("nav.item.contact"),
  };
  // #9465: tallet ved Planlægning i telefonens bundmenu = løb, der mangler udtagelse.
  const phoneNavBar = {
    unread,
    planningCount: selectionReminder.tone === "none" ? 0 : selectionReminder.count,
    planningUrgent: selectionReminder.tone === "urgent",
    planningLabel: t(selectionReminder.tone === "urgent" ? "a11y.selectionReminderUrgent" : "a11y.selectionReminder"),
    menuNews: menuHasNews(navGroups, bottomItems, badgeCounts, dotFlags),
    menuNewsLabel: t("a11y.menuHasNews"),
  };

  return (
    <div className="min-h-screen bg-cz-body flex">
      {shortcutsOn && session && (
        <Suspense fallback={null}>
          <ShortcutsLayer />
        </Suspense>
      )}
      {/* Desktop sidebar — persistent nav chrome (like MobileQuickNav), NOT a
          transient overlay: it's always mounted, main content is pushed right
          via md:ms-52 so nothing legitimately competes with it spatially.
          z-overlay is reserved for dismissible layers (the mobile drawer
          below, backdrops, tours) — giving the static sidebar that tier
          buried anything portaled near it (#2880 CI regression: the
          LanguageSwitcher's portaled dropdown, anchored inside this sidebar's
          footer, uses a fixed z-index and was left below it). z-nav keeps the
          sidebar above sticky page content while staying under dropdown-tier
          portals/modals/toasts. */}
      {/* #9504: Log ud lykkedes ikke, og spilleren er stadig logget ind. */}
      <ToastViewport
        toasts={signOutError ? [{ id: "sign-out", tone: "danger", title: t("networkError") }] : []}
        onDismiss={dismissSignOutError}
      />
      <aside className="hidden md:flex flex-col w-52 shrink-0 bg-cz-sidebar border-r border-cz-sidebar-border fixed top-0 left-0 h-full z-nav">
        <SidebarContent {...sidebarProps} onNav={() => {}} />
      </aside>

      {/* Mobile sidebar overlay — genuinely transient/dismissible (backdrop +
          click-away), so z-overlay is correct here. */}
      {mobileOpen && !phoneNavOn && (
        <div className="fixed inset-0 z-overlay md:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setMobileOpen(false)} />
          <aside className="absolute left-0 top-0 h-full w-52 bg-cz-sidebar border-r border-cz-sidebar-border z-10">
            {/* #9153: skuffen gentager ikke bundbjælkens punkter (kortere Klubhus på telefonen). */}
            <SidebarContent {...sidebarProps} navGroups={sentenceCaseOn ? withoutQuickNavItems(navGroups) : navGroups} onNav={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      {/* #9465: telefonens menu nedefra med alle punkter fra computeren (withoutQuickNavItems gælder ikke her). */}
      {mobileOpen && phoneNavOn && (
        <PhoneMenu {...sidebarProps} accountGroupKey={ACCOUNT_GROUP_KEY} navBar={phoneNavBar} onClose={closePhoneMenu} />
      )}

      {/* Main content — min-w-0 så flex-child'en kan krympe til viewporten i
          stedet for at vokse med bredt indhold (fx en bred tabel i overflow-x-auto).
          Uden den blæser indholdets min-content MAIN ud over mobil-viewporten →
          horizontal overflow + shrink-to-fit-skalering → klikpunkter rammer
          nabolayout (#1872). */}
      <main className={`flex-1 min-w-0 md:ms-52 min-h-screen${phoneNavOn ? " pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]" : ""}`}>
        {/* #3941 — Race Control driftsbanner: øverst på ALLE manager-sider, under
            den (mobile) top-nav og over den paddede indholds-wrapper. Renderer
            intet når der ingen aktive ops_notices er (fetch fejler stille). */}
        <RaceControlBanner />
        <RacePauseInfoBar />{/* #7335 */}
        <PreviousDateSettlingNotice />{/* #9435: et gem venter, mens gårsdagen tælles op */}

        {/* Mobile topbar — bevidst IKKE sticky: den skal scrolle med indholdet
            og ikke "følge med op" og stjæle plads på små skærme (#1007).
            #9465: væk, når den nye navigation er tændt; menuen, indbakken og
            sproget nås da fra bunden. */}
        {!phoneNavOn && <div className="md:hidden flex items-center justify-between px-4 bg-cz-sidebar border-b border-cz-sidebar-border">
          {/* #4983: prikken ved "Planlægning" bor inde i drawer'en, så på mobil
              ville markeringen først være synlig EFTER at manageren selv åbnede
              menuen — og accept-kriteriet i #4983 er netop "uden at skulle
              opdage det ved et tilfælde". Hamburger-knappen bærer derfor samme
              tone som nav-prikken. Bevidst KUN påmindelsen: patch notes-/forum-
              prikkerne (#3811/#4118) har samme begrænsning, men at give dem
              passiv mobil-synlighed er en selvstændig beslutning, ikke noget
              denne PR skal afgøre. */}
          <button
            onClick={() => setMobileOpen(true)}
            aria-label={selectionReminder.tone === "none"
              ? t("a11y.openMenu")
              : `${t("a11y.openMenu")} (${selectionReminder.tone === "urgent" ? t("a11y.selectionReminderUrgent") : t("a11y.selectionReminder")})`}
            className="inline-flex min-h-12 min-w-12 items-center justify-center text-cz-sidebar-2 hover:text-cz-sidebar-1"
          >
            <span className="relative">
              <MenuIcon aria-hidden="true" className="w-6 h-6" />
              {selectionReminder.tone !== "none" && (
                <span
                  aria-hidden="true"
                  className={`absolute -top-0.5 -right-0.5 block w-2 h-2 rounded-full ${NAV_DOT_TONE_CLASS[selectionReminder.tone]}`}
                />
              )}
            </span>
          </button>
          <Link to="/dashboard" aria-label={t("nav.item.dashboard")} className="flex min-h-12 items-center gap-2 rounded hover:opacity-80 transition-opacity">
            <Wordmark forceDark className="h-5 w-auto" alt="" />
          </Link>
          <div className="flex items-center gap-2">
            <LanguageSwitcher surface="sidebar" />
            <NavLink to="/notifications" aria-label={t("a11y.openNotifications")} className="inline-flex min-h-12 min-w-12 items-center justify-center">
              <span className="relative">
                <BellIcon aria-hidden="true" className="w-5 h-5 text-cz-sidebar-2 hover:text-cz-sidebar-1" />
                {unread > 0 && (
                  <span className="absolute -top-1 -right-1 bg-cz-accent text-cz-on-accent text-3xs font-black min-w-3.5 h-3.5 px-0.5 rounded-full flex items-center justify-center leading-none tabular-nums">
                    {formatNavBadgeCount(unread)}
                  </span>
                )}
              </span>
            </NavLink>
          </div>
        </div>}

        {/* #2849 bølge 4: kanonisk side-padding jf. PAGE_TEMPLATES.md — pt-7 px-8
            pb-16 på desktop, 16px sider på mobil. pb-24 på mobil er IKKE spec-drift:
            den clearer den fixede MobileQuickNav-bar. T3-full-bleed-ruter får ingen
            padding/cap — siden ejer selv hero-bleed + indre containere. */}
        <div className={isFullBleedRoute(location.pathname)
          ? ""
          : `pt-4 px-4 pb-24 md:pt-7 md:px-8 md:pb-16 mx-auto ${isWideContent ? "max-w-full" : "max-w-6xl"}`}>
          {/* #5435: rating-kontakten — alle sider skifter model samtidig. */}
          <RiderRatingModeGate>
            {teamUnknown ? <TeamUnknown /> : <Outlet />}
          </RiderRatingModeGate>
        </div>
      </main>

      {phoneNavOn
        ? <PhoneQuickNav {...phoneNavBar} menuOpen={mobileOpen} onToggleMenu={() => setMobileOpen(true)} />
        : <MobileQuickNav unread={unread} />}
      {needsSetup && (
        <SetupWizardModal
          onComplete={handleSetupComplete}
          initialTeamName={setupPrefill.teamName}
          initialManagerName={setupPrefill.managerName}
        />
      )}
      {/* #2602: én modal-instans delt af desktop- og mobil-sidebaren (begge
          knapper kalder samme setFeedbackOpen via sidebarProps). */}
      {feedbackOpen && (
        <Suspense fallback={null}>
          <FeedbackModal open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}
