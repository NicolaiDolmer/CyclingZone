// #9329 · Tabelstandardens ramme (TASTE P25, ejer 9/12: B). Spec, fallback og
// målinger: docs/design/TABLE_STANDARD.md §2.
//
// "page" (Chrome/Edge 156+): siden ruller som én flade. Rammen er en
// single-axis scroll container (kun vandret), så overskriften følger siden.
// Skinnen under tabellen er en tom rulleflade i tabellens bredde, sticky nederst
// på skærmen (over bundmenuen), og holdes i takt med tabellen begge veje.
//
// "box" (Safari, iPhone, Firefox): rammen er en boks, hvis højde måles fra dens
// egen top, så bunden og scrollbaren står på skærmen.
import { useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject, type ReactNode } from "react";
import { FRAME_BOX, FRAME_FLAT, FRAME_PAGE, RAIL } from "../dataTableStyles.js";
import { RAIL_HEIGHT_VAR } from "./summaryRowModel.ts";
import { boxMaxHeightCss, frameBoxed, frameModeFor, showRail, type FrameMode } from "./tanstackTableModel.ts";

function supportsCss(): ((condition: string) => boolean) | null {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") return null;
  return (condition: string) => CSS.supports(condition);
}

/** Rammens form. Afgøres én gang; browseren skifter ikke evne undervejs. */
export function useFrameMode(): FrameMode {
  const [mode] = useState<FrameMode>(() => frameModeFor(supportsCss()));
  return mode;
}

interface TableFrameProps {
  mode: FrameMode;
  scrollerRef: MutableRefObject<HTMLDivElement | null>;
  /** Regionens navn (tabellens label), så rulleområdet kan findes og rulles med tastaturet. */
  label?: string;
  /** Om viewporten er høj nok til fallback-boksen (SCROLL_BOX_QUERY). Ellers ruller siden. */
  tallViewport: boolean;
  /** Ændres, når kolonnesættet eller rækkerne ændrer tabellens bredde. */
  layoutKey: string;
  children: ReactNode;
}

export function TableFrame({ mode, scrollerRef, label, tallViewport, layoutKey, children }: TableFrameProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [rail, setRail] = useState(false);
  // #9447: den faste sumlinje står over skinnen, så skinnens højde skal kendes.
  const [railHeight, setRailHeight] = useState(0);
  const [frameTop, setFrameTop] = useState<number | null>(null);

  // Bredden (skinne) og toppen (boks) måles ved hver ændring af layoutet.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return undefined;
    const measure = () => {
      setWidth(scroller.scrollWidth);
      setRail(showRail(mode, scroller.scrollWidth, scroller.clientWidth));
      if (mode === "box") setFrameTop(scroller.getBoundingClientRect().top + window.scrollY);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => measure());
    observer.observe(scroller);
    const table = scroller.firstElementChild;
    if (table) observer.observe(table);
    // Indhold over rammen (filtre der foldes ud) flytter toppen.
    if (mode === "box") observer.observe(document.body);
    return () => observer.disconnect();
  }, [mode, scrollerRef, layoutKey]);

  // Skinne og tabel følges ad begge veje. Den side, der lige er sat, ignorerer
  // sit eget ekko, så de to ikke skubber til hinanden.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const track = railRef.current;
    setRailHeight(rail && track ? track.offsetHeight : 0);
    if (!rail || !scroller || !track) return undefined;
    track.scrollLeft = scroller.scrollLeft;
    let echo: HTMLElement | null = null;
    const follow = (from: HTMLElement, to: HTMLElement) => () => {
      if (echo === from) {
        echo = null;
        return;
      }
      if (to.scrollLeft !== from.scrollLeft) {
        echo = to;
        to.scrollLeft = from.scrollLeft;
      }
    };
    const fromTable = follow(scroller, track);
    const fromRail = follow(track, scroller);
    scroller.addEventListener("scroll", fromTable, { passive: true });
    track.addEventListener("scroll", fromRail, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", fromTable);
      track.removeEventListener("scroll", fromRail);
    };
  }, [rail, scrollerRef]);

  const boxed = frameBoxed(mode, tallViewport);
  const boxStyle: CSSProperties | undefined = boxed ? { maxHeight: boxMaxHeightCss(frameTop) } : undefined;

  return (
    <div data-table-frame={mode} style={{ [RAIL_HEIGHT_VAR]: `${railHeight}px` } as CSSProperties}>
      <div
        ref={scrollerRef}
        className={mode === "page" ? FRAME_PAGE : boxed ? FRAME_BOX : FRAME_FLAT}
        data-rail={rail ? "on" : undefined}
        role="region"
        aria-label={label}
        tabIndex={0}
        style={boxStyle}
      >
        {children}
      </div>
      {rail && (
        <div
          ref={railRef}
          className={RAIL}
          style={{ bottom: "var(--cz-mobile-nav-offset, 0px)" }}
          data-table-rail=""
          aria-hidden="true"
          tabIndex={-1}
        >
          <div style={{ width, height: 1 }} />
        </div>
      )}
    </div>
  );
}
