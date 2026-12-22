// #8737 · Den fælles del til paneler nedefra på telefonen. Bygget på React Aria Components' egen
// `Sheet` (1.23.0): browseren flytter panelet med sin egen rulning, så det følger fingeren, falder
// på plads ved et kort træk og lukker ved et langt træk eller et hurtigt svirp.
//
// Lukkes ved: træk eller svirp ned fra hovedet, tryk udenfor, Escape og panelets lukkeknap.
// Rul inde i panelet lukker aldrig: kroppen beholder rulningen, og bundlinjen kan ikke trækkes lodret.
//
// `onClose` er en ANMODNING, som før: siger ejeren nej (ugemte ændringer), bliver panelet
// monteret, og et panel, der er trukket væk, glider op igen. Panelet er åbent, så længe det er monteret.
//
// Hedder BottomSheet, fordi Dialog.tsx allerede har en `Sheet` (bundark på telefon, vindue på computer).
import { useEffect, useRef, type ReactNode, type TouchEvent } from "react";
import { Sheet, SheetBackdrop, SheetContent, SheetOverlay } from "react-aria-components";

const SWIPE = 60; // pixels: et bevidst stryg, ikke et tryk der rykker sig lidt
const TOP_LAYER = "data-react-aria-top-layer";
const SCROLLER = "[data-sheet-scroll]";
const SCROLL_END_WAIT = 120; // ms uden rulning = rulningen er slut (ældre Safari)

interface Point { x: number; y: number }

/** Vandret stryg på hovedet: "next" mod venstre, "prev" mod højre. Lodrette træk ejer browseren. */
export function swipeSide(start: Point, end: Point): "prev" | "next" | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) <= SWIPE || Math.abs(dx) <= Math.abs(dy)) return null;
  return dx < 0 ? "next" : "prev";
}

const SURFACE = {
  /** Efter indholdet, højst 88 % af skærmen. */
  fit: { panel: "bg-cz-card", content: "max-h-[88dvh]", header: "px-3 pb-2.5", handle: "mb-2", body: "p-3", bodyLast: "px-3 pt-3 pb-[max(0.75rem,var(--sheet-inset))]" },
  /** Fast højde på 90 %, til et helt arbejdsbord. */
  tall: { panel: "bg-cz-body", content: "min-h-[90dvh] max-h-[90dvh]", header: "bg-cz-card px-2 pb-2", handle: "mb-1.5", body: "p-2", bodyLast: "px-2 pt-2 pb-[max(0.5rem,var(--sheet-inset))]" },
} as const;

export interface BottomSheetProps {
  /** Dialogens tilgængelige navn. */
  label: string;
  /** Hovedets indhold under håndtaget. Skal have en lukkeknap (træk må aldrig være eneste vej). */
  header: ReactNode;
  /** Anmodning om at lukke. Bliver panelet monteret, glider det op igen. */
  onClose: () => void;
  /** Vandret stryg på hovedet: forrige/næste. */
  onPrev?: (() => void) | null;
  onNext?: (() => void) | null;
  /** Fast linje i bunden. */
  footer?: ReactNode;
  size?: keyof typeof SURFACE;
  testId?: string;
  children: ReactNode;
}

/**
 * React Aria venter på `scrollend`, før fokus flyttes ind i panelet. Safari fik først hændelsen sent,
 * så uden den her ville fokus blive på siden bagved på ældre iPhones.
 */
function emitScrollEnd(scroller: HTMLElement): (() => void) | undefined {
  if ("onscrollend" in window) return undefined;
  let timer = 0;
  const onScroll = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => scroller.dispatchEvent(new Event("scrollend")), SCROLL_END_WAIT);
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    window.clearTimeout(timer);
    scroller.removeEventListener("scroll", onScroll);
  };
}

/**
 * React Aria gør alt uden for panelet utilgængeligt. Kittets ældre lag (rytterkortet, tabellens
 * filterark, toasts) lægger sig direkte i body og skal stadig kunne bruges oven på panelet, og et
 * tryk i dem må ikke lukke det. React Arias egne lag styrer sig selv. Kan slettes, når de ældre lag er flyttet.
 */
function keepLegacyLayersUsable(): () => void {
  const marked = new Set<HTMLElement>();
  const mark = (node: Node) => {
    if (!(node instanceof HTMLElement) || node.hasAttribute(TOP_LAYER)) return;
    if (node.matches("[data-rac]") || node.querySelector("[data-rac]")) return;
    node.setAttribute(TOP_LAYER, "");
    marked.add(node);
  };
  document.querySelectorAll("body > .z-toast").forEach(mark);
  const observer = new MutationObserver((changes) => {
    for (const change of changes) change.addedNodes.forEach(mark);
  });
  observer.observe(document.body, { childList: true });
  return () => {
    observer.disconnect();
    marked.forEach((node) => node.removeAttribute(TOP_LAYER));
  };
}

export function BottomSheet({ label, header, onClose, onPrev = null, onNext = null, footer = null, size = "fit", testId, children }: BottomSheetProps) {
  const overlay = useRef<HTMLDivElement>(null);
  const touch = useRef<Point | null>(null);
  const settle = useRef(0);
  const look = SURFACE[size];

  useEffect(() => {
    const scroller = overlay.current?.querySelector<HTMLElement>(SCROLLER);
    const stopScrollEnd = scroller ? emitScrollEnd(scroller) : undefined;
    const stopLayers = keepLegacyLayersUsable();
    return () => {
      window.cancelAnimationFrame(settle.current);
      stopScrollEnd?.();
      stopLayers();
    };
  }, []);

  const requestClose = () => {
    onClose();
    // Er panelet her stadig om to billeder, blev lukningen afvist: træk det op på plads igen.
    window.cancelAnimationFrame(settle.current);
    settle.current = window.requestAnimationFrame(() => {
      settle.current = window.requestAnimationFrame(() => {
        const scroller = overlay.current?.querySelector<HTMLElement>(SCROLLER);
        const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        scroller?.scrollTo({ top: scroller.scrollHeight, behavior: calm ? "auto" : "smooth" });
      });
    });
  };

  const onTouchStart = (e: TouchEvent) => {
    const p = e.touches.length === 1 ? e.touches[0] : null;
    touch.current = p ? { x: p.clientX, y: p.clientY } : null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    const p = e.changedTouches[0];
    if (!start || !p) return;
    const side = swipeSide(start, { x: p.clientX, y: p.clientY });
    if (side === "next") onNext?.();
    else if (side === "prev") onPrev?.();
  };

  return (
    <SheetOverlay ref={overlay} isOpen onOpenChange={(open) => { if (!open) requestClose(); }} className="z-modal" data-testid={testId}>
      {/* Laget bagved bliver lysere, mens panelet trækkes ned. */}
      <SheetBackdrop className="bg-black/40" swipeAnimation="cz-overlay-fade" />
      <Sheet overscrollPadding className={`w-full rounded-t-cz border-t border-cz-border outline-hidden ${look.panel}`}>
        <SheetContent
          aria-label={label}
          // --sheet-inset: telefonens bundstreg eller tastaturet, det der fylder mest.
          className={`flex flex-col outline-hidden [--sheet-inset:max(env(safe-area-inset-bottom,0px),var(--sheet-scroll-padding-y,0px))] ${look.content}`}
        >
          <header className={`shrink-0 touch-pan-y rounded-t-cz border-b border-cz-border pt-1.5 ${look.header}`} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} onTouchCancel={() => { touch.current = null; }}>
            <div aria-hidden="true" className={`mx-auto h-1 w-10 rounded-full bg-cz-3/40 ${look.handle}`} />
            {header}
          </header>
          {/* Den usynlige pixel i bunden gør kroppen rulbar, også når indholdet er kort: kun en rulbar flade
              kan holde på et træk, så det ikke flytter hele panelet. */}
          <div
            className={`relative min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-pb-[var(--sheet-inset)] any-pointer-coarse:after:absolute any-pointer-coarse:after:left-0 any-pointer-coarse:after:top-full any-pointer-coarse:after:h-px any-pointer-coarse:after:w-px any-pointer-coarse:after:content-[''] ${footer ? look.body : look.bodyLast}`}
          >
            {children}
          </div>
          {footer && (
            <div className="shrink-0 touch-pan-x border-t border-cz-border px-3 pb-[max(0.75rem,var(--sheet-inset))] pt-3">{footer}</div>
          )}
        </SheetContent>
      </Sheet>
    </SheetOverlay>
  );
}
