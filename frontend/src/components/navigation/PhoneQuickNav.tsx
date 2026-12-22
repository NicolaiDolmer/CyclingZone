// #9465 · Telefonens bundmenu bag phone_nav_9465 (ejervalg 17/12): Dashboard,
// Indbakke, Mit Hold, Planlægning og Menu. Planlægning viser et tal, når et løb
// mangler udtagelse. Afløser MobileQuickNav, når kontakten er tændt.
//
// PhoneNavBar er selve rækken. Den tegnes også nederst i menu-arket, så knapperne
// kan bruges, mens menuen er åben (et modalt ark gør alt bag sig inaktivt).

import { useLayoutEffect, useRef, type ComponentType } from "react";
import { Link, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import { CalendarIcon, HomeIcon, InboxIcon, MenuIcon, StarIcon } from "../ui/icons";
import { formatNavBadgeCount } from "../../lib/navBadges.js";
import { pathMatchesNavItem } from "../../lib/navMatching.js";
import { MOBILE_NAV_OFFSET_VAR, useMobileNavOffset } from "../../lib/mobileNavOffset.ts";
import { EDGE_TO_EDGE_QUERY, PHONE_NAV_CLEARANCE_VAR, viewportContent } from "../../lib/phoneNav.ts";

type Badge = "unread" | "planning";
interface Tab {
  to: string;
  labelKey: string;
  Icon: ComponentType<{ size?: number; "aria-hidden"?: "true" }>;
  badge?: Badge;
}

export const PHONE_NAV_TABS: readonly Tab[] = [
  { to: "/dashboard", labelKey: "nav.item.dashboard", Icon: HomeIcon },
  { to: "/notifications", labelKey: "nav.item.notifications", Icon: InboxIcon, badge: "unread" },
  { to: "/team", labelKey: "nav.item.team", Icon: StarIcon },
  { to: "/planning", labelKey: "nav.item.planning", Icon: CalendarIcon, badge: "planning" },
];

export interface PhoneNavBarProps {
  unread: number;
  /** Løb, der mangler udtagelse før fristen (0 = intet tal). */
  planningCount: number;
  /** Rødt tal, når holdet reelt ikke stiller op (PLANNING_CENTER_RULES, #4983). */
  planningUrgent: boolean;
  /** Hvad tallet ved Planlægning betyder, til skærmlæsere. */
  planningLabel: string;
  /** Er der noget nyt i menuen, som de andre knapper ikke viser? (lib/phoneMenuNews.ts) */
  menuNews: boolean;
  /** Hvad prikken på Menu betyder, til skærmlæsere. */
  menuNewsLabel: string;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onNavigate?: () => void;
}

const TAB =
  "relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 px-0.5 py-1 text-2xs font-medium transition-colors focus-visible:outline-cz-accent focus-visible:-outline-offset-2";
const tone = (active: boolean) => (active ? "text-cz-accent" : "text-cz-sidebar-2 hover:text-cz-sidebar-1");
const LABEL = "max-w-full text-center leading-tight wrap-break-word";

function CountBadge({ count, label, urgent = false }: { count: number; label?: string; urgent?: boolean }) {
  if (count <= 0) return null;
  return (
    <span className={`absolute -right-2 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-3xs font-black leading-none tabular-nums ${urgent ? "bg-cz-danger text-cz-card" : "bg-cz-accent text-cz-on-accent"}`}>
      {formatNavBadgeCount(count)}
      {label && <span className="sr-only"> {label}</span>}
    </span>
  );
}

export function PhoneNavBar({ unread, planningCount, planningUrgent, planningLabel, menuNews, menuNewsLabel, menuOpen, onToggleMenu, onNavigate }: PhoneNavBarProps) {
  const { t } = useTranslation("common");
  const location = useLocation();
  const counts: Record<Badge, number> = { unread, planning: planningCount };
  const showNews = menuNews && !menuOpen;
  return (
    <div className="flex border-t border-cz-sidebar-border bg-cz-sidebar pb-[env(safe-area-inset-bottom)]">
      {PHONE_NAV_TABS.map(({ to, labelKey, Icon, badge }) => {
        const isCurrent = pathMatchesNavItem(location, { to });
        return (
          <Link
            key={to}
            to={to}
            onClick={onNavigate}
            aria-current={isCurrent ? "page" : undefined}
            className={`${TAB} ${tone(isCurrent && !menuOpen)}`}
          >
            <span className="relative">
              <Icon size={20} aria-hidden="true" />
              {badge && <CountBadge count={counts[badge]} label={badge === "planning" ? planningLabel : undefined} urgent={badge === "planning" && planningUrgent} />}
            </span>
            <span className={LABEL}>{t(labelKey)}</span>
          </Link>
        );
      })}
      <button
        type="button"
        onClick={(event) => {
          // Safari giver ikke en knap fokus ved tryk, og så kan arket ikke sende
          // fokus tilbage hertil, når det lukker.
          event.currentTarget.focus({ preventScroll: true });
          onToggleMenu();
        }}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
        className={`${TAB} ${tone(menuOpen)}`}
      >
        <span className="relative">
          <MenuIcon size={20} aria-hidden="true" />
          {/* Åben menu viser selv det nye ved punkterne, så prikken står kun på den lukkede. */}
          {showNews && <span aria-hidden="true" data-menu-news="" className="absolute -right-1.5 -top-0.5 block h-2 w-2 rounded-full bg-cz-accent" />}
        </span>
        <span className={LABEL}>{t("nav.item.menu")}</span>
        {showNews && <span className="sr-only">{menuNewsLabel}</span>}
      </button>
    </div>
  );
}

/** Siden tegner helt ud til kanten, mens bundmenuen er der, så bundstregen kan måles. */
function useEdgeToEdge() {
  useLayoutEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!meta || typeof window.matchMedia !== "function") return undefined;
    const original = meta.content;
    const query = window.matchMedia(EDGE_TO_EDGE_QUERY);
    const apply = () => { meta.content = viewportContent(original, query.matches); };
    apply();
    query.addEventListener("change", apply);
    return () => {
      query.removeEventListener("change", apply);
      meta.content = original;
    };
  }, []);
}

/** Flader, der først flyttes op over bundmenuen med denne navigation (sammenlign-bjælken), læser højden herfra. */
function useNavClearance() {
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    style.setProperty(PHONE_NAV_CLEARANCE_VAR, `var(${MOBILE_NAV_OFFSET_VAR}, 0px)`);
    return () => { style.removeProperty(PHONE_NAV_CLEARANCE_VAR); };
  }, []);
}

/** Holder uret og batteriet læselige, når siden ruller under telefonens statuslinje. Højden er 0 uden statuslinje. */
function StatusBarStrip() {
  return <div aria-hidden="true" data-phone-status-strip className="pointer-events-none fixed inset-x-0 top-0 z-nav h-[env(safe-area-inset-top)] bg-cz-body md:hidden" />;
}

export default function PhoneQuickNav(props: PhoneNavBarProps) {
  // #5561: højden (inklusive bundstregen) publiceres som --cz-mobile-nav-offset,
  // så samtykke-, release- og NPS-bjælken står over menuen.
  const navRef = useRef<HTMLElement>(null);
  useMobileNavOffset(navRef);
  useEdgeToEdge();
  useNavClearance();
  return (
    <>
      <StatusBarStrip />
      <nav ref={navRef} data-mobile-quick-nav="" className="fixed inset-x-0 bottom-0 z-nav md:hidden">
        <PhoneNavBar {...props} />
      </nav>
    </>
  );
}
