// #9465 · Telefonens menu bag phone_nav_9465 (ejervalg 17/12, billede 13c panel 2):
// åbner nedefra og rummer ALLE punkter fra computerens menu, i to spalter med
// grupper, der kan lukkes. Saldo, division, søgning og luk står øverst; sproget
// ligger under Konto og hjælp. Bundmenuen bliver stående under arket.
//
// Bygget på kittets React Aria-overlay (#9073): modal semantik, fokus-fælde,
// Escape og fokus tilbage til knappen. Tilbageknappen lukker via
// closeOnPlatformBack.ts, i de browsere der har CloseWatcher.
//
// Hver gang menuen åbnes, er Klubhus og Marked foldet ud, plus den gruppe man er i
// (ejer 22/12). Valget lever kun, mens menuen er åben, og rører ikke computerens menu.
//
// Hentes doven fra Layout, så React Aria ikke lander i hovedpakken.

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import {
  KeepAboveWindowsUsable,
  Menu,
  MenuItem,
  MenuTrigger,
  OverlayButton,
  OverlayDialog,
  OverlayModal,
  OverlayScrim,
} from "../ui/overlay/index.ts";
import { CheckIcon, ChevronDownIcon, SearchIcon, XIcon } from "../ui/icons";
import Skeleton from "../ui/Skeleton";
import BetaBadge from "../ui/BetaBadge.tsx";
import ProBadge from "../ProBadge";
import DiscordJoinLink from "../DiscordJoinLink";
import LanguageSwitcherFlag from "../LanguageSwitcherFlag.jsx";
import { LockedSalesAmount } from "../finance/LockedSaleEscrows.tsx";
import SidebarSearch from "./SidebarSearch.tsx";
import NavGroupSignal from "./NavGroupSignal.tsx";
import { PhoneNavBar, type PhoneNavBarProps } from "./PhoneQuickNav.tsx";
import type { MarketBalance } from "../../data/marketBalance.ts";
import { LANGUAGES } from "../../i18n/languages.js";
import { useLanguage } from "../../lib/language";
import { useMenuHeader } from "../../lib/menuHeader.ts";
import { formatNumber } from "../../lib/intl";
import { financeLinkState } from "../../lib/financeTelemetry.ts";
import { pathMatchesNavItem } from "../../lib/navMatching.js";
import { resolveNavBadgeCount } from "../../lib/navBadges.js";
import { resolveNavDot } from "../../lib/patchNotesUnread.js";
import { resolveNavDotTone, type SelectionReminderTone } from "../../lib/selectionReminder.ts";
import { isGroupOpen, summarizeGroupSignals } from "../../lib/navOpenGroups.ts";
import { groupsOpenAtStart } from "../../lib/phoneNav.ts";
import { useCloseOnDesktop } from "./closeOnDesktop.ts";
import { useCloseOnPlatformBack } from "./closeOnPlatformBack.ts";
import { useBottomSlot } from "../../lib/bottomSlot.ts";

export interface PhoneMenuItem {
  to: string;
  label: string;
  badge?: boolean;
  beta?: boolean;
  dot?: boolean;
  dotLabel?: string;
  dotLabelUrgent?: string;
  exact?: boolean;
  excludeQuery?: string;
  /** Venter på data: pladsen holdes fri, men punktet kan ikke ses eller bruges (#9181). */
  waiting?: boolean;
}
export interface PhoneMenuGroup { key: string; label: string; items: PhoneMenuItem[] }

export interface PhoneMenuSheetProps {
  viewerId?: string;
  onClose: () => void;
  navBar: Pick<PhoneNavBarProps, "unread" | "planningCount" | "planningUrgent" | "planningLabel" | "menuNews" | "menuNewsLabel">;
  /** Computerens grupper, urørte: intet punkt udelades, fordi det også står i bunden. */
  navGroups: PhoneMenuGroup[];
  bottomItems: PhoneMenuItem[];
  accountGroupKey: string;
  badgeCounts: Record<string, number>;
  dotFlags: Record<string, boolean>;
  dotTones: Record<string, SelectionReminderTone | undefined>;
  team: { id: string; division?: number | null } | null;
  balance: number | null;
  marketBalance: MarketBalance | null;
  onlineCount: number;
  isAnonymous: boolean;
  signOut: () => void;
  onOpenFeedback: () => void;
  contactLabel: string;
  logoutLabel: string;
  loginLabel: string;
}

const ROW = "flex min-h-12 min-w-0 items-center justify-between gap-2 rounded-cz px-2 py-1.5 text-start text-[15px] leading-tight focus-visible:outline-cz-accent focus-visible:-outline-offset-2";
// Punkterne er lysere end gruppenavnet, som i ejervalgets billede (TASTE regel A: gruppenavnet er dæmpet).
const ROW_IDLE = "text-cz-sidebar-1/80 hover:bg-cz-sidebar-hover hover:text-cz-sidebar-1";
const GROUP_IDLE = "text-cz-sidebar-2 hover:bg-cz-sidebar-hover hover:text-cz-sidebar-1";
const ICON_BUTTON = "grid h-11 w-11 shrink-0 place-items-center rounded-cz text-cz-sidebar-1 hover:bg-cz-sidebar-hover focus-visible:outline-cz-accent focus-visible:-outline-offset-2";

type Signals = Pick<PhoneMenuSheetProps, "badgeCounts" | "dotFlags" | "dotTones">;

function itemSignal(item: PhoneMenuItem, { badgeCounts, dotFlags, dotTones }: Signals) {
  return {
    count: resolveNavBadgeCount(item, badgeCounts),
    dot: resolveNavDot(item, dotFlags),
    tone: resolveNavDotTone(item, dotTones),
  };
}

function MenuLink({ item, signals, onNavigate }: { item: PhoneMenuItem; signals: Signals; onNavigate: () => void }) {
  const location = useLocation();
  const isCurrent = pathMatchesNavItem(location, item);
  const signal = itemSignal(item, signals);
  // Samme regel som computerens menupunkt: ved et tal vises prikken kun, når det haster.
  const dot = signal.dot && (signal.count === 0 || signal.tone === "urgent");
  return (
    <Link
      to={item.to}
      state={item.to === "/finance" ? financeLinkState("menu") : undefined}
      onClick={onNavigate}
      aria-current={isCurrent ? "page" : undefined}
      className={`${item.waiting ? "invisible " : ""}${ROW} ${isCurrent ? "bg-cz-accent/12 font-medium text-cz-accent" : ROW_IDLE}`}
    >
      <span className="min-w-0 wrap-break-word">
        {item.label}
        {item.beta && <BetaBadge stage="beta" className="ms-1.5" />}
      </span>
      {(signal.count > 0 || dot) && (
        <NavGroupSignal
          signal={{ ...signal, dot }}
          label={signal.tone === "urgent" ? item.dotLabelUrgent ?? item.dotLabel : item.dotLabel}
        />
      )}
    </Link>
  );
}

function Group({ label, isOpen, onToggle, signals, items, first, newsLabel, children }: {
  label: string; isOpen: boolean; onToggle: () => void; signals: Signals; items: PhoneMenuItem[]; first: boolean; newsLabel: string; children: ReactNode;
}) {
  const listId = useId();
  const signal = summarizeGroupSignals(items.map((item) => itemSignal(item, signals)));
  return (
    <section className={`px-2 ${!first && !isOpen ? "border-t border-cz-sidebar-border" : ""}`}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        className={`w-full font-semibold ${ROW} ${GROUP_IDLE}`}
      >
        {label}
        <span className="flex shrink-0 items-center gap-2">
          {!isOpen && (signal.count > 0 || signal.dot) && <NavGroupSignal signal={signal} label={newsLabel} />}
          <ChevronDownIcon size={16} aria-hidden="true" className={isOpen ? "rotate-180" : ""} />
        </span>
      </button>
      {isOpen && <div id={listId} className="grid grid-cols-2 gap-x-1">{children}</div>}
    </section>
  );
}

function LanguageRow() {
  const { t } = useTranslation("common");
  // language.jsx er uden egne typer (createContext(null)).
  const { language, setLanguage } = useLanguage() as unknown as { language: string; setLanguage: (code: string) => void };
  const current = LANGUAGES.find((l) => l.code === language) ?? LANGUAGES[0];
  return (
    <MenuTrigger
      placement="top end"
      trigger={
        <OverlayButton className={`col-span-2 ${ROW} ${ROW_IDLE}`}>
          <span>{t("language.label")}</span>
          <span className="flex items-center gap-2 text-cz-sidebar-1">
            <LanguageSwitcherFlag code={current.flag} />
            {current.nativeLabel}
            <ChevronDownIcon size={16} aria-hidden="true" />
          </span>
        </OverlayButton>
      }
    >
      <Menu
        aria-label={t("language.label")}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[current.code]}
        onAction={(key) => setLanguage(String(key))}
      >
        {LANGUAGES.map((l) => (
          <MenuItem key={l.code} id={l.code} textValue={l.nativeLabel} icon={<LanguageSwitcherFlag code={l.flag} />}>
            <span lang={l.code} className="flex items-center justify-between gap-2">
              {l.nativeLabel}
              {l.beta && ` (${t("language.betaBadge")})`}
              {l.code === current.code && <CheckIcon size={16} aria-hidden="true" />}
            </span>
          </MenuItem>
        ))}
      </Menu>
    </MenuTrigger>
  );
}

// #9181: linjer, der ikke er hentet endnu, holder deres plads, så punkterne under toppen står
// stille. Indtil saldoen er her, står der "Menu" på dens linje, som før.
function BalanceHeader({ viewerId, team, balance, marketBalance }: Pick<PhoneMenuSheetProps, "viewerId" | "team" | "balance" | "marketBalance">) {
  const { t } = useTranslation(["common", "finance"]);
  const header = useMenuHeader({ viewerId, team, balance, marketBalance });
  if (!marketBalance && !header.reservedBalance) return <p className="text-base font-semibold text-cz-sidebar-1">{t("nav.item.menu")}</p>;
  const locked = marketBalance?.locked ?? 0;
  const pro = header.pro ?? header.reservedPro;
  return (
    <>
      {!marketBalance ? (
        <p className="text-base font-semibold leading-6 text-cz-sidebar-1">{t("nav.item.menu")}</p>
      ) : marketBalance.mode === "pending" ? (
        <Skeleton className="my-1 h-4 w-28 opacity-40" />
      ) : (
        <p className="font-mono text-base font-bold leading-6 tabular-nums text-cz-accent">
          {marketBalance.mode === "available"
            ? t("finance:balance.available", { value: formatNumber(marketBalance.value) })
            : <><span className="sr-only">{t("sidebar.balance")} </span>{formatNumber(marketBalance.value)} CZ$</>}
        </p>
      )}
      {locked > 0 && (
        <p className="font-mono text-2xs tabular-nums text-cz-sidebar-2">
          {t("finance:balance.lockedInBids", { value: formatNumber(locked) })}
        </p>
      )}
      {locked === 0 && header.reservedBalance === "available" && <p aria-hidden="true" className="invisible font-mono text-2xs">{"\u00a0"}</p>}
      <LockedSalesAmount total={header.salesTotal} className="text-2xs text-cz-sidebar-2" />
      {header.reservedSales && <p aria-hidden="true" className="invisible font-mono text-2xs">{"\u00a0"}</p>}
      <p className="flex flex-wrap items-center gap-2 text-[13px] leading-5 text-cz-sidebar-1">
        {team?.division != null && t("sidebar.division", { division: team.division })}
        {header.reservedDivision && <span aria-hidden="true" className="invisible">{"\u00a0"}</span>}
        {pro && <span className={header.pro ? "contents" : "invisible inline-flex"}><ProBadge isFounder={pro === "founder"} /></span>}
      </p>
    </>
  );
}

export default function PhoneMenuSheet(props: PhoneMenuSheetProps) {
  const {
    onClose, navBar, navGroups, bottomItems, accountGroupKey, badgeCounts, dotFlags, dotTones,
    viewerId, team, balance, marketBalance, onlineCount, isAnonymous, signOut, onOpenFeedback, contactLabel, logoutLabel, loginLabel,
  } = props;
  const { t } = useTranslation("common");
  const signals: Signals = { badgeCounts, dotFlags, dotTones };
  const location = useLocation();
  const [openGroups, setOpenGroups] = useState(() => groupsOpenAtStart(
    [...navGroups, { key: accountGroupKey, items: bottomItems }].find((g) => g.items.some((item) => pathMatchesNavItem(location, item)))?.key,
  ));
  const toggleGroup = (key: string) => setOpenGroups((current) => ({ ...current, [key]: !current[key] }));
  useCloseOnPlatformBack(onClose);
  // Cookie-, opdaterings-, spørgsmåls- og installationsbjælken er væk, mens menuen er åben (ejer 23/12).
  useBottomSlot("menu", true);
  const searchId = useId();
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement>(null);

  // Drejes telefonen, så computerens menu tager over, skal arket væk: skjult med
  // CSS alene ville det stadig holde resten af siden inaktiv.
  useCloseOnDesktop(onClose);

  function closeSearch() {
    setSearchOpen(false);
    searchButtonRef.current?.focus();
  }
  // Escape i søgefeltet lukker kun søgningen. Uden preventDefault ville browserens
  // CloseWatcher lukke hele menuen med det samme tryk.
  function keepEscapeInSearch(event: KeyboardEvent) {
    if (event.key === "Escape") event.preventDefault();
  }
  function closeThen(action: () => void) {
    onClose();
    action();
  }

  const group = (g: PhoneMenuGroup, first: boolean, extra?: ReactNode) => (
    <Group
      key={g.key}
      label={g.label}
      items={g.items}
      first={first}
      isOpen={isGroupOpen(g.key, openGroups)}
      onToggle={() => toggleGroup(g.key)}
      signals={signals}
      newsLabel={t("a11y.navGroupHasNews")}
    >
      {g.items.map((item) => <MenuLink key={item.to} item={item} signals={signals} onNavigate={onClose} />)}
      {extra}
    </Group>
  );

  // z-modal som alle vinduer: beskeder (z-toast) ligger over og kan bruges,
  // og et vindue, der åbner senere, lægger sig øverst.
  return (
    <OverlayScrim
      isOpen
      isDismissable
      onOpenChange={(open) => { if (!open) onClose(); }}
      className="cz-overlay-backdrop fixed inset-0 z-modal flex flex-col overscroll-contain bg-black/60 pt-[calc(env(safe-area-inset-top)+0.5rem)] md:hidden"
    >
      <OverlayModal className="flex min-h-0 flex-1 flex-col outline-hidden">
        <OverlayDialog aria-label={t("nav.item.menu")} className="flex min-h-0 flex-1 flex-col outline-hidden">
          <KeepAboveWindowsUsable />
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Fast højde: en gruppe, der foldes ud, flytter aldrig det, man lige trykkede på. */}
            <div
              data-phone-menu=""
              className="cz-phone-menu-panel flex min-h-0 flex-1 flex-col rounded-t-cz bg-cz-sidebar text-cz-sidebar-1"
            >
              <div className="flex shrink-0 items-start gap-1 border-b border-cz-sidebar-border py-2 pe-2 ps-4">
                <div className="min-w-0 flex-1">
                  <BalanceHeader viewerId={viewerId} team={team} balance={balance} marketBalance={marketBalance} />
                </div>
                {!isAnonymous && (
                  <button
                    ref={searchButtonRef}
                    type="button"
                    onClick={() => setSearchOpen((open) => !open)}
                    aria-expanded={searchOpen}
                    aria-controls={searchOpen ? searchId : undefined}
                    aria-label={t("sidebar.searchOpen")}
                    className={ICON_BUTTON}
                  >
                    <SearchIcon size={20} aria-hidden="true" />
                  </button>
                )}
                <button type="button" onClick={onClose} aria-label={t("actions.close")} className={ICON_BUTTON}>
                  <XIcon size={20} aria-hidden="true" />
                </button>
              </div>

              <div
                data-phone-menu-scroll=""
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2"
              >
                {searchOpen && (
                  <div id={searchId} className="pt-2" onKeyDownCapture={keepEscapeInSearch}>
                    <SidebarSearch onNavigate={onClose} onClose={closeSearch} />
                  </div>
                )}
                {navGroups.map((g, index) => group(g, index === 0))}
                {group({ key: accountGroupKey, label: t("nav.group.accountHelp"), items: bottomItems }, false, (
                  <>
                    <button type="button" onClick={() => closeThen(onOpenFeedback)} className={`${ROW} ${ROW_IDLE}`}>{contactLabel}</button>
                    <DiscordJoinLink variant="sidebar" source="discord_join_link_sidebar" label={t("sidebar.joinDiscord")} onClick={onClose} className="mx-0! min-h-12 px-2! text-[15px]! text-cz-sidebar-1/80!" />
                    {isAnonymous
                      ? <Link to="/login" onClick={onClose} className={`${ROW} ${ROW_IDLE}`}>{loginLabel}</Link>
                      : <button type="button" onClick={() => closeThen(signOut)} className={`${ROW} ${ROW_IDLE}`}>{logoutLabel}</button>}
                    <LanguageRow />
                  </>
                ))}
                {onlineCount > 0 && (
                  <p className="flex items-center gap-1.5 border-t border-cz-sidebar-border px-4 pt-3 text-2xs text-cz-sidebar-2">
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-cz-success" />
                    {t("sidebar.onlineNow", { count: onlineCount })}
                  </p>
                )}
              </div>
            </div>
          </div>
          <PhoneNavBar {...navBar} menuOpen onToggleMenu={onClose} onNavigate={onClose} />
        </OverlayDialog>
      </OverlayModal>
    </OverlayScrim>
  );
}
