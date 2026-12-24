import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { tabClass, tabListClass } from "./tabsStyles.js";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons/index.jsx";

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

function OverflowHint({ side }) {
  const left = side === "left";
  return (
    <span
      aria-hidden="true"
      data-testid={left ? "tab-overflow-hint-left" : "tab-overflow-hint"}
      className={`pointer-events-none absolute inset-y-0 flex w-6 items-center justify-center border-cz-border bg-cz-body text-cz-2 md:hidden ${left ? "start-0 border-e" : "end-0 border-s"}`}
    >
      {left ? <ChevronLeftIcon size={14} /> : <ChevronRightIcon size={14} />}
    </span>
  );
}

// #3200: Rul kun fanerækken, så et faneskift ikke flytter siden lodret.
/** @param {HTMLDivElement} scroller */
function revealSelectedTab(scroller) {
  const tab = scroller.querySelector('[role="tab"][aria-selected="true"]');
  if (!tab || scroller.scrollWidth <= scroller.clientWidth) return;
  const viewportLeft = scroller.getBoundingClientRect().left + scroller.clientLeft;
  const viewportRight = viewportLeft + scroller.clientWidth;
  const { left, right, width } = tab.getBoundingClientRect();
  const delta = left < viewportLeft || width > scroller.clientWidth
    ? left - viewportLeft
    : Math.max(0, right - viewportRight);
  if (delta) scroller.scrollBy({ left: delta, behavior: "instant" });
}

// #4625 (slice 3 af #4622) — WAI-ARIA tabs-mønsteret i fuld: Left/Right flytter
// ét tab, Home/End hopper til første/sidste (audit-krav "tastaturnavigation").
//
// #9447: `overflowHint` er standard for ALLE fanerækker. Foer var det et tilvalg,
// som kun Indbakken brugte, saa fanerne paa de oevrige sider blev skaaret midt i
// et ord paa telefon uden tegn paa mere. `overflowHint={false}` slaar det fra.
export function TabList({ label, className = "", fit = false, accent = false, overflowHint = true, children }) {
  const value = useContext(TabsContext)?.value;
  const listRef = useRef(null);
  const frameRef = useRef(null);
  const [reserveGutters, setReserveGutters] = useState(false);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [hasNext, setHasNext] = useState(false);

  useLayoutEffect(() => {
    const scroller = /** @type {HTMLDivElement | null} */ (listRef.current);
    const frame = /** @type {HTMLDivElement | null} */ (frameRef.current);
    if (!overflowHint || !scroller || !frame) return undefined;

    const updateHints = () => {
      setHasPrevious(scroller.scrollLeft > 1);
      setHasNext(scroller.scrollWidth - scroller.scrollLeft - scroller.clientWidth > 1);
    };
    const updateLayout = () => {
      // Rammens bredde inkluderer pilenes plads. Ellers kunne pladsen selv skabe overløb.
      setReserveGutters(scroller.scrollWidth - frame.clientWidth > 1);
      revealSelectedTab(scroller);
      updateHints();
    };
    updateLayout();
    scroller.addEventListener("scroll", updateHints, { passive: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateLayout);
    if (!resize) window.addEventListener("resize", updateLayout);
    resize?.observe(scroller);
    const observeTabs = () => {
      for (const tab of scroller.querySelectorAll('[role="tab"]')) resize?.observe(tab);
    };
    observeTabs();
    const mutation = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      observeTabs();
      updateLayout();
    });
    mutation?.observe(scroller, { childList: true, subtree: true, characterData: true });
    return () => {
      mutation?.disconnect();
      resize?.disconnect();
      scroller.removeEventListener("scroll", updateHints);
      if (!resize) window.removeEventListener("resize", updateLayout);
    };
  }, [overflowHint]);

  useLayoutEffect(() => {
    const scroller = /** @type {HTMLDivElement | null} */ (listRef.current);
    if (scroller) revealSelectedTab(scroller);
  }, [value, reserveGutters, overflowHint]);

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
    <div ref={frameRef} className={`relative min-w-0 ${reserveGutters ? "px-6 md:px-0" : ""}`}>
      {list}
      {reserveGutters && hasPrevious && <OverflowHint side="left" />}
      {reserveGutters && hasNext && <OverflowHint side="right" />}
    </div>
  );
}

// #7778: `id` (valgfri) lader et panel pege paa fanen med aria-labelledby.
export function Tab({ value: tabValue, className = "", id = /** @type {string | undefined} */ (undefined), children }) {
  const ctx = useContext(TabsContext);
  const fit = useContext(TabListFitContext);
  const accent = useContext(TabListAccentContext);
  const active = ctx?.value === tabValue;

  return (
    <button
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

// #9447 (bag titles_tabcounts_9447): det ene udseende for et tal i en fane. Mørkt =
// noget venter på spilleren. Dæmpet (`muted`) = et loft, fx antal mod truploft.
// Ingen parenteser, intet guld, ingen farvede mærker.
export function TabCount({ value, muted = false }) {
  return (
    <>
      {" "}
      <span className={`ms-0.5 font-data text-[13px] tabular-nums ${muted ? "font-normal text-cz-3" : "font-semibold text-cz-1"}`}>
        {value}
      </span>
    </>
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
