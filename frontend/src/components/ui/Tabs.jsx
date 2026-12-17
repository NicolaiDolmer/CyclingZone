import { createContext, useContext, useEffect, useRef, useState } from "react";
import { tabClass, tabListClass } from "./tabsStyles.js";
import { ChevronRightIcon } from "./icons/index.jsx";

const TabsContext = createContext(null);
// #5485: `fit` saettes paa TabList og gaelder alle dens faner (se tabsStyles.js).
const TabListFitContext = createContext(false);
// #7778 udgave E: `accent` paa TabList = guld-tekst paa den aktive fane (tabsStyles.js).
const TabListAccentContext = createContext(false);

export function Tabs({ value, onChange, className = "", children }) {
  return (
    <TabsContext.Provider value={{ value, onChange }}>
      <div className={className}>{children}</div>
    </TabsContext.Provider>
  );
}

// #9447 (ejer 17/12, MOBILE_TASTE "Trykflader, rulleområder og sortering": "Giv
// vandret rul et scroll-hint"): tegnet paa mere. En vandret raekke, der kan rulle
// mod slutningen, faar en smal celle med pil i kanten, saa en fane eller chip,
// der er skaaret midt i et ord, ikke ligner en fejl. Samme tegn for fanerækker
// og tabellernes kolonne-chips (MobileTableChips.jsx): eet tegn, eet sted.
//
// `itemSelector` er de boern, hvis bredde kan aendre sig efter mount (sprogskift,
// tal i en fane); de observeres, saa tegnet foelger med uden et resize.
export function useOverflowHint(scrollerRef, { enabled = true, itemSelector = "" } = {}) {
  const [hasMore, setHasMore] = useState(false);
  useEffect(() => {
    const scroller = /** @type {HTMLElement | null} */ (scrollerRef.current);
    if (!enabled || !scroller) return undefined;

    const update = () => setHasMore(scroller.scrollWidth - scroller.scrollLeft - scroller.clientWidth > 1);
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resize?.observe(scroller);
    const observeItems = () => {
      if (itemSelector) for (const item of scroller.querySelectorAll(itemSelector)) resize?.observe(item);
    };
    observeItems();
    // En fane eller chip, der kommer til efter mount (kontakt, data), aendrer
    // raekkens indhold uden at aendre dens ramme. Uden dette blev tegnet staaende forkert.
    const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      observeItems();
      update();
    });
    mutation?.observe(scroller, { childList: true, subtree: true });
    return () => {
      mutation?.disconnect();
      resize?.disconnect();
      scroller.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [scrollerRef, enabled, itemSelector]);
  return enabled && hasMore;
}

// Selve tegnet: ligger oven paa raekkens sidste 24 px i en `relative` ramme. Kun
// under `md`; paa computer har raekkerne plads, og musen har et rullehjul.
export function OverflowHint({ testId = "tab-overflow-hint" }) {
  return (
    <span
      aria-hidden="true"
      data-testid={testId}
      className="pointer-events-none absolute inset-y-0 end-0 flex w-6 items-center justify-center border-s border-cz-border bg-cz-body text-cz-2 md:hidden"
    >
      <ChevronRightIcon size={14} />
    </span>
  );
}

// #4625 (slice 3 af #4622) — WAI-ARIA tabs-mønsteret i fuld: Left/Right flytter
// ét tab, Home/End hopper til første/sidste (audit-krav "tastaturnavigation").
//
// #9447: `overflowHint` er standard for ALLE fanerækker. Foer var det et tilvalg,
// som kun Indbakken brugte, saa fanerne paa de oevrige sider blev skaaret midt i
// et ord paa telefon uden tegn paa mere. `overflowHint={false}` slaar det fra.
export function TabList({ label, className = "", fit = false, accent = false, overflowHint = true, children }) {
  const listRef = useRef(null);
  const hasMore = useOverflowHint(listRef, { enabled: overflowHint, itemSelector: '[role="tab"]' });
  const onKeyDown = (e) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
    const tabs = Array.from(listRef.current?.querySelectorAll('[role="tab"]') ?? []);
    const i = tabs.indexOf(document.activeElement);
    if (i === -1) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0
      : e.key === "End" ? tabs.length - 1
      : e.key === "ArrowRight" ? (i + 1) % tabs.length
      : (i - 1 + tabs.length) % tabs.length;
    tabs[next]?.focus();
    tabs[next]?.click();
  };
  const list = (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      aria-orientation="horizontal"
      onKeyDown={onKeyDown}
      className={tabListClass({ className, fit })}
    >
      <TabListFitContext.Provider value={fit}>
        <TabListAccentContext.Provider value={accent}>{children}</TabListAccentContext.Provider>
      </TabListFitContext.Provider>
    </div>
  );
  if (!overflowHint) return list;
  return (
    <div className="relative min-w-0">
      {list}
      {hasMore && <OverflowHint />}
    </div>
  );
}

// #7778: `id` (valgfri) lader et panel pege paa fanen med aria-labelledby.
export function Tab({ value: tabValue, className = "", id = /** @type {string | undefined} */ (undefined), children }) {
  const ctx = useContext(TabsContext);
  const fit = useContext(TabListFitContext);
  const accent = useContext(TabListAccentContext);
  const active = ctx?.value === tabValue;
  const ref = useRef(null);

  // #3200: fanerækken scroller vandret på mobil. Da Indbakken fik sin femte
  // fane, lå den aktive fane uden for skærmen på 390px når man kom ind via et
  // deep link — ingen understregning nogen steder, og fanen kunne kun findes
  // ved at gætte at rækken kunne skubbes.
  //
  // Kun VANDRET, og kun på selve tablisten. Den oplagte `scrollIntoView({
  // block: "nearest" })` blev prøvet først og rullede HELE siden nogle få
  // pixels, så den klistrede topbjælke forsvandt ud af billedet på mobil
  // (fanget af core-smoke's finance-snapshot). Et fane-skift må aldrig flytte
  // sidens lodrette position.
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    const list = el?.closest('[role="tablist"]');
    if (!el || !list) return;
    if (list.scrollWidth <= list.clientWidth) return; // rækken kan ikke scrolle
    const pad = 16;
    const left = el.offsetLeft - list.offsetLeft;
    const right = left + el.offsetWidth;
    if (left - pad < list.scrollLeft) {
      list.scrollLeft = Math.max(0, left - pad);
    } else if (right + pad > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = right + pad - list.clientWidth;
    }
  }, [active]);

  return (
    <button
      ref={ref}
      id={id}
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={() => ctx?.onChange?.(tabValue)}
      className={`${tabClass({ active, fit, accent })} ${className}`}
    >
      {children}
    </button>
  );
}

export function TabPanel({ value: panelValue, className = "", children }) {
  const ctx = useContext(TabsContext);
  if (ctx?.value !== panelValue) return null;
  return (
    <div role="tabpanel" className={className}>
      {children}
    </div>
  );
}
