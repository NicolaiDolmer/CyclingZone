// #8009: hvilken side er spilleren på vej til? Én lytter for hele appen i stedet for kode på hvert link.
// Datalaget hentes først ved det første tegn, så ingen anden side bliver tungere.
//
// Browserens egne "speculation rules" bruges ikke: de henter hele dokumenter og virker ikke i en
// app, der skifter side uden at hente et nyt dokument (Modern Web Guidance, improve-next-page-load-performance).

import { importWithoutReload } from "./chunkErrors.js";

export type PageIntent = { page: "training" } | { page: "selection"; raceId: string };

/** Så længe skal musen hvile på linket, før det tæller. */
export const HOVER_MS = 80;

/** Kun links, der åbner Træning eller holdets udtagelse. Andre løbslinks viser ikke udtagelsen først. */
export function pageIntent(href: string | null | undefined, origin: string): PageIntent | null {
  if (!href) return null;
  let url: URL;
  try { url = new URL(href, origin); } catch { return null; }
  if (url.origin !== origin) return null;
  if (url.pathname === "/training") return { page: "training" };
  const race = /^\/races\/([^/]+)$/.exec(url.pathname);
  if (race?.[1] && (url.hash === "#selection" || url.searchParams.get("tab") === "team")) {
    return { page: "selection", raceId: decodeURIComponent(race[1]) };
  }
  return null;
}

type Connection = { saveData?: boolean; effectiveType?: string };
/** Ingen forudhentning med databesparelse eller på en langsom forbindelse. */
export function mayPrefetch(connection: Connection | undefined): boolean {
  return !connection?.saveData && !/(^|-)[23]g$/.test(connection?.effectiveType ?? "");
}

export function listenForPageIntent(
  target: Document,
  prefetch: (intent: PageIntent) => unknown = (intent) => importWithoutReload(() => import("../data/prefetchPages.ts")).then((m) => m.prefetchPage(intent)).catch(() => null),
  connection: () => Connection | undefined = () => (navigator as Navigator & { connection?: Connection }).connection,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const intentOf = (event: Event) => {
    const link = (event.target as Element | null)?.closest?.("a[href]");
    if (!link || link.getAttribute("target") === "_blank") return null;
    const intent = pageIntent(link.getAttribute("href"), target.location.origin);
    // Står spilleren allerede på siden, er der intet at hente på forhånd.
    if (intent?.page === "training" && target.location.pathname === "/training") return null;
    return intent;
  };
  const go = (intent: PageIntent) => { if (mayPrefetch(connection())) void prefetch(intent); };
  const over = (event: PointerEvent) => {
    clearTimeout(timer);
    if (event.pointerType !== "mouse") return;
    const intent = intentOf(event);
    if (intent) timer = setTimeout(() => go(intent), HOVER_MS);
  };
  const down = (event: PointerEvent) => {
    clearTimeout(timer);
    const intent = intentOf(event);
    if (intent) go(intent);
  };
  target.addEventListener("pointerover", over, { passive: true });
  target.addEventListener("pointerdown", down, { passive: true });
  return () => {
    clearTimeout(timer);
    target.removeEventListener("pointerover", over);
    target.removeEventListener("pointerdown", down);
  };
}
