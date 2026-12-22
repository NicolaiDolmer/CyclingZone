// #8009: hent den næste sides KODE, når et internt link trykkes ned, får fokus
// eller holdes kort under musen. Ingen data hentes, så antallet af API-kald er
// uændret. Kaldet går gennem sidens egen `preload()` (lazyWithRetry), altså
// samme import-funktion som lazy() — modulet hentes derfor kun én gang.
import { matchRoutes } from "react-router";

export type PreloadablePage = { preload?: () => Promise<unknown> };
export type PreloadRoute = { path: string; page: PreloadablePage };

type NetworkState = {
  onLine?: boolean;
  connection?: { saveData?: boolean; effectiveType?: string };
};

type InstallOptions = {
  routes: PreloadRoute[];
  target?: Window;
  hoverDelayMs?: number;
};

const HOVER_DELAY_MS = 65;

// Antal hentninger på forhånd, der er i gang lige nu.
let pending = 0;
// Fejl-events holdt tilbage imens, og de fejl der viste sig at være vores egne.
const held: Array<Event & { payload?: unknown }> = [];
const ownErrors = new Set<unknown>();
// Stylesheets en hentning på forhånd ikke fik. Vite springer dem over næste
// gang, så de skal hentes igen, når spilleren går videre.
const failedStyles = new Set<string>();

// En hentning på forhånd må aldrig genindlæse siden. Vites helper melder enhver
// fejlet import på `vite:preloadError`, som chunkErrors.js svarer på med et
// reload. Eventet holdes tilbage, mens en hentning på forhånd er i gang.
function holdBackRecovery(event: Event) {
  if (pending === 0) return;
  event.stopImmediatePropagation();
  held.push(event);
}

/** Når sidste hentning er færdig, sendes andres fejl videre til den normale recovery. */
function settlePreload(error: unknown) {
  if (error) {
    ownErrors.add(error);
    const href = /unable to preload css for (\S+)/i.exec(String((error as Error).message))?.[1];
    if (href) failedStyles.add(href);
  }
  pending -= 1;
  if (pending > 0) return;
  for (const event of held.splice(0)) {
    if (!ownErrors.has(event.payload)) event.target?.dispatchEvent(event);
  }
}

function restoreStylesheets(target: Window) {
  for (const href of failedStyles) {
    const sheet = target.document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = href;
    // Fejler den også nu, er spilleren på vej ind på siden: så gælder den normale recovery.
    sheet.onerror = () => {
      sheet.remove();
      const { Event: TargetEvent } = target as Window & typeof globalThis;
      target.dispatchEvent(new TargetEvent("vite:preloadError", { cancelable: true }));
    };
    target.document.head.append(sheet);
  }
  failedStyles.clear();
}

/**
 * Skal registreres FØR installChunkReloadHandlers: browseren kalder lyttere på
 * window i den rækkefølge, de blev registreret (også på tværs af capture).
 */
export function installPreloadErrorShield(target: EventTarget) {
  target.addEventListener("vite:preloadError", holdBackRecovery);
}

// Ved import, ikke i en effect: App.jsx's imports evalueres, før main.jsx
// registrerer recovery-handlerne.
if (typeof window !== "undefined") installPreloadErrorShield(window);

/** Databesparelse, langsom forbindelse eller offline: hent ikke noget på forhånd. */
export function shouldSkipPreload(network: NetworkState | undefined): boolean {
  if (network?.onLine === false) return true;
  const connection = network?.connection;
  if (!connection) return false;
  return connection.saveData === true || /2g$/.test(connection.effectiveType ?? "");
}

export function findPreloadPage(routes: PreloadRoute[], pathname: string): PreloadablePage | null {
  const matches = matchRoutes(
    routes.map(({ path, page }) => ({ path, handle: page })),
    pathname,
  );
  return (matches?.at(-1)?.route.handle as PreloadablePage | undefined) ?? null;
}

function linkFromEvent(event: Event): HTMLAnchorElement | null {
  const node = event.target as Partial<Element> | null;
  return (node?.closest?.("a[href]") as HTMLAnchorElement | null | undefined) ?? null;
}

/** Stien for et link der navigerer i appen i samme fane, ellers null. */
function internalPath(link: HTMLAnchorElement, origin: string): string | null {
  if (link.hasAttribute("download") || (link.target && link.target !== "_self")) return null;
  return link.origin === origin ? link.pathname : null;
}

export function installRouteCodePreload({
  routes,
  target = window,
  hoverDelayMs = HOVER_DELAY_MS,
}: InstallOptions): () => void {
  const doc = target.document;
  const requested = new Set<PreloadablePage>();
  let hovered: HTMLAnchorElement | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;

  const preloadLink = (link: HTMLAnchorElement) => {
    if (shouldSkipPreload(target.navigator as NetworkState)) return;
    const pathname = internalPath(link, target.location.origin);
    const page = pathname ? findPreloadPage(routes, pathname) : null;
    if (!page?.preload || requested.has(page)) return;
    requested.add(page);
    pending += 1;
    page.preload().then(
      (result) => settlePreload((result as { preloadError?: unknown } | undefined)?.preloadError),
      settlePreload,
    );
  };

  const cancelHover = () => {
    clearTimeout(hoverTimer);
    hovered = null;
  };

  const onPointerDown = (event: PointerEvent) => {
    // Ctrl/cmd-klik og andre knapper åbner ikke siden i denne fane.
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = linkFromEvent(event);
    if (link) preloadLink(link);
  };

  const onFocusIn = (event: FocusEvent) => {
    const link = linkFromEvent(event);
    if (link) preloadLink(link);
  };

  const onPointerOver = (event: PointerEvent) => {
    // Berøring har ingen "hold over"; den dækkes af pointerdown.
    if (event.pointerType !== "mouse") return;
    const link = linkFromEvent(event);
    if (link === hovered) return;
    cancelHover();
    if (!link) return;
    hovered = link;
    hoverTimer = setTimeout(() => preloadLink(link), hoverDelayMs);
  };

  const onPointerOut = (event: PointerEvent) => {
    if (hovered && !hovered.contains(event.relatedTarget as Node | null)) cancelHover();
  };

  const onClick = (event: Event) => {
    if (failedStyles.size > 0 && linkFromEvent(event)) restoreStylesheets(target);
  };

  doc.addEventListener("click", onClick, { capture: true });
  doc.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
  doc.addEventListener("focusin", onFocusIn, { passive: true });
  doc.addEventListener("pointerover", onPointerOver, { passive: true });
  doc.addEventListener("pointerout", onPointerOut, { passive: true });

  return () => {
    cancelHover();
    doc.removeEventListener("click", onClick, { capture: true });
    doc.removeEventListener("pointerdown", onPointerDown, { capture: true });
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("pointerover", onPointerOver);
    doc.removeEventListener("pointerout", onPointerOut);
  };
}
