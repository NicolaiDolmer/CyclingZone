// #9181 (LCP): start et lazy barns chunk (lazyWithRetry's `preload`), hvis det
// har en. Bruges af I18nReadyGate, mens sidens tekster hentes.

type MaybePreloadable = { type?: { preload?: () => unknown } } | null | undefined;

/** `children` er et React-element (eller tekst/intet). */
export function preloadLazyChild(children: unknown): void {
  const type = (children as MaybePreloadable)?.type;
  if (typeof type?.preload === "function") type.preload();
}
