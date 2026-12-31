// #8737 · Den fælles del til paneler nedefra på telefonen. Bygget på React Aria Components' egen
// `Sheet` (1.23.0): browseren flytter panelet med sin egen rulning, så det følger fingeren og falder
// på plads efter et kort træk. Alene lukker den først efter en halv skærm; her lukker et slip også
// efter en tredjedel af panelet eller et hurtigt svirp.
//
// Lukkes ved: træk eller svirp ned fra hovedet, tryk udenfor, Escape, panelets lukkeknap og
// telefonens tilbage (i browsere med CloseWatcher, som kittets vinduer).
// Rul inde i panelet lukker aldrig: kroppen beholder rulningen, og bundlinjen kan ikke trækkes lodret.
//
// `onClose` er en ANMODNING, som før: siger ejeren nej (ugemte ændringer), bliver panelet
// monteret, og et panel, der er trukket væk, glider op igen. Panelet er åbent, så længe det er monteret.
//
// Hedder BottomSheet, fordi Dialog.tsx allerede har en `Sheet` (bundark på telefon, vindue på computer).
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode, type TouchEvent } from "react";
import { Sheet, SheetBackdrop, SheetContent, SheetOverlay } from "react-aria-components";
import { registerDialogLayer } from "../../../hooks/useModalA11y.js";
import { CloseOnPlatformBack, rearmPlatformBack } from "./Dialog.tsx";

const SWIPE = 60; // pixels: et bevidst stryg, ikke et tryk der rykker sig lidt
const PULL_SHARE = 1 / 3; // så stor en del af panelet skal trækkes ned, før et slip lukker
const FLICK_SPEED = 0.4; // pixels pr. ms: et svirp lukker, selv om det er kort
const TOP_LAYER = "data-react-aria-top-layer";
const SCROLLER = "[data-sheet-scroll]";
const SPEED_WINDOW = 100; // ms: farten måles på det sidste stykke, så en pause før svirpet ikke tæller
const GLIDE = 220; // ms: så længe er panelet om at glide væk eller op på plads efter et slip
const ARRIVE_MAX = 1000; // ms: derefter styrer React Aria selv åbningen
const CONTENT = "[data-sheet-content]";

interface Point { x: number; y: number }

/** Vandret stryg på hovedet: "next" mod venstre, "prev" mod højre. Lodrette træk ejer browseren. */
export function swipeSide(start: Point, end: Point): "prev" | "next" | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) <= SWIPE || Math.abs(dx) <= Math.abs(dy)) return null;
  return dx < 0 ? "next" : "prev";
}

/** Lukker panelet, når fingeren slipper efter `dy` pixels ned med farten `speed` (pixels pr. ms)? */
export function releaseCloses(dy: number, speed: number, panelHeight: number): boolean {
  // På vej op igen: spilleren har fortrudt, uanset hvor langt nede panelet er.
  if (dy <= SWIPE || speed <= -FLICK_SPEED / 2) return false;
  return dy >= panelHeight * PULL_SHARE || speed >= FLICK_SPEED;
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

interface Mover {
  slide: (to: "away" | "rest") => void;
  /** Panelets fart nedad lige nu, i pixels pr. ms. null, når panelet ikke har flyttet sig under trækket. */
  speed: () => number | null;
  stop: () => void;
}

/**
 * Panelet ligger i React Arias rulleflade, og browseren kan rulle den af andre grunde end en finger:
 * scrollIntoView på et felt, piletaster, musehjul. Her holdes panelet på plads, indtil en finger tager
 * fat, og igen, så snart det er tilbage. Derfor kan rul og tastatur aldrig lukke det ved et uheld.
 *
 * Af samme grund står panelet på plads med det samme ved åbning, som før: et tryk midt i en glidende
 * åbning ville stoppe rulningen, og så faldt panelet ned og lukkede sig selv.
 */
export function holdInPlace(overlay: HTMLElement, scroller: HTMLElement): Mover {
  const deadline = performance.now() + ARRIVE_MAX;
  let entered = false;
  let frame = 0;
  let touching = false;
  let loose = false;
  let gliding = 0;
  const snap = scroller.style.scrollSnapType;
  let moved = false;
  let trail: { top: number; at: number }[] = [];
  const rest = () => scroller.scrollHeight - scroller.clientHeight;
  const atRest = () => scroller.scrollTop >= rest() - 1;
  const letGo = () => {
    window.cancelAnimationFrame(gliding);
    gliding = 0;
    loose = false;
    scroller.style.scrollSnapType = snap;
  };
  // Glider på vores eget ur, billede for billede. Browserens egen bevægelse efter slippet (snap og
  // efterløb) ville ellers kunne afbryde en almindelig blød rulning og trække panelet den gale vej.
  const glide = (to: "away" | "rest") => {
    window.cancelAnimationFrame(gliding);
    const from = scroller.scrollTop;
    const began = performance.now();
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const step = () => {
      const t = calm ? 1 : Math.min(1, (performance.now() - began) / GLIDE);
      const target = to === "away" ? 0 : rest();
      scroller.scrollTo({ top: target + (from - target) * (1 - t) ** 3, behavior: "instant" });
      gliding = t < 1 ? window.requestAnimationFrame(step) : 0;
      if (!gliding && to === "rest") letGo();
    };
    step();
  };
  const hold = () => {
    const now = performance.now();
    trail = [...trail.filter((p) => now - p.at < SPEED_WINDOW), { top: scroller.scrollTop, at: now }];
    if (!loose && !atRest()) scroller.scrollTo({ top: rest(), behavior: "instant" });
    else if (loose && !touching && !gliding && atRest()) letGo();
  };
  const onScroll = () => {
    moved = true;
    hold();
  };
  const onTouch = (e: globalThis.TouchEvent) => {
    touching = e.touches.length > 0;
    if (touching) {
      moved = false;
      trail = [];
      letGo();
      loose = true;
    } else hold();
  };
  // React Aria flytter først fokus ind i panelet efter `scrollend`. Den kommer ikke, når panelet
  // allerede står rigtigt, og ældre Safari har den slet ikke, så den sendes herfra.
  const arrive = () => {
    const entering = overlay.hasAttribute("data-entering");
    if ((entered && !entering) || performance.now() > deadline) return;
    entered ||= entering;
    hold();
    if (entering) scroller.dispatchEvent(new Event("scrollend"));
    frame = window.requestAnimationFrame(arrive);
  };
  const touchEvents = ["touchstart", "touchend", "touchcancel"] as const;
  for (const name of touchEvents) overlay.addEventListener(name, onTouch, { passive: true });
  scroller.addEventListener("scroll", onScroll, { passive: true });
  arrive();
  return {
    slide(to) {
      if (to === "rest" && atRest()) return;
      loose = true;
      // Uden snap: browseren trækker ellers panelet tilbage mod den nærmeste halvdel af skærmen.
      scroller.style.scrollSnapType = "none";
      glide(to);
    },
    speed() {
      if (!moved) return null;
      const now = performance.now();
      const first = trail.find((p) => now - p.at < SPEED_WINDOW);
      return first && now > first.at ? (first.top - scroller.scrollTop) / (now - first.at) : 0;
    },
    stop() {
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(gliding);
      for (const name of touchEvents) overlay.removeEventListener(name, onTouch);
      scroller.removeEventListener("scroll", onScroll);
    },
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
  // Bjælker i bunden og installationstilbuddets rod, der allerede står der, når panelet åbner.
  document.querySelectorAll("body > .z-toast, body > [data-cz-pwa-root]").forEach(mark);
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
  const touch = useRef<(Point & { at: number }) | null>(null);
  const mover = useRef<Mover | null>(null);
  const settle = useRef(0);
  const layer = useRef<ReturnType<typeof registerDialogLayer> | null>(null);
  const look = SURFACE[size];

  useLayoutEffect(() => {
    const scroller = overlay.current?.querySelector<HTMLElement>(SCROLLER);
    mover.current = overlay.current && scroller ? holdInPlace(overlay.current, scroller) : null;
    const stopLayers = keepLegacyLayersUsable();
    // Samme stak som vinduerne: rytterkortet og de andre ældre lag ved, at de ligger oven på panelet.
    const content = overlay.current?.querySelector<HTMLElement>(CONTENT);
    layer.current = content ? registerDialogLayer(content, { shared: true }) : null;
    return () => {
      layer.current?.remove();
      layer.current = null;
      window.cancelAnimationFrame(settle.current);
      mover.current?.stop();
      stopLayers();
    };
  }, []);

  const requestClose = () => {
    onClose();
    // Er panelet her stadig om to billeder, blev lukningen afvist: træk det op på plads igen.
    window.cancelAnimationFrame(settle.current);
    settle.current = window.requestAnimationFrame(() => {
      settle.current = window.requestAnimationFrame(() => {
        mover.current?.slide("rest");
        rearmPlatformBack();
      });
    });
  };

  // De ældre lag har ingen vagt for telefonens tilbage. Ligger et af dem øverst, er det dét, der lukkes.
  const closeFromPlatform = () => {
    if (layer.current?.closeAbove()) rearmPlatformBack();
    else requestClose();
  };

  // React Aria hører kun Escape, når fokus er i panelet. Lige efter åbning, eller når det fokuserede felt
  // er forsvundet, er det ikke; Escape skal lukke alligevel. Et lag ovenpå styrer sin egen Escape, og React Aria gør
  // de paneler, der ligger under et andet, inaktive: kun det øverste må lukke.
  const onStrayEscape = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (document.activeElement?.closest("[data-rac]") || document.querySelector(`[${TOP_LAYER}] [role=dialog]`)) return;
    if (overlay.current?.closest("[inert], [aria-hidden=true]") || !layer.current?.isTop()) return;
    e.preventDefault();
    requestClose();
  });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onStrayEscape(e);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);

  const onTouchStart = (e: TouchEvent) => {
    // Et lag åbnet herfra (rytterkortet) sender sine berøringer op gennem React; de er ikke panelets.
    const p = e.touches.length === 1 && e.currentTarget.contains(e.target as Node) ? e.touches[0] : null;
    touch.current = p ? { x: p.clientX, y: p.clientY, at: e.timeStamp } : null;
  };
  const onTouchEnd = (e: TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    const p = e.changedTouches[0];
    if (!start || !p) return;
    const side = swipeSide(start, { x: p.clientX, y: p.clientY });
    if (side === "next") onNext?.();
    else if (side === "prev") onPrev?.();
    const panelHeight = overlay.current?.querySelector<HTMLElement>(CONTENT)?.offsetHeight ?? window.innerHeight;
    // Browseren ville selv fortsætte i fingerens retning og lukke efter et kort, roligt træk. Slippet
    // afgøres her, så det er ens hver gang. Er panelet gledet ud af syne, kalder React Aria onOpenChange.
    const dy = p.clientY - start.y;
    const speed = mover.current?.speed() ?? dy / Math.max(e.timeStamp - start.at, 1);
    mover.current?.slide(!side && releaseCloses(dy, speed, panelHeight) ? "away" : "rest");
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
          <CloseOnPlatformBack close={closeFromPlatform} />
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
