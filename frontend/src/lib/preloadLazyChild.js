// #9181 (LCP): start et lazy barns chunk (lazyWithRetry's `preload`), hvis det
// har en. Bruges af I18nReadyGate, mens sidens tekster hentes.

/** @param {unknown} children et React-element (eller tekst/intet) */
export function preloadLazyChild(children) {
  const type = /** @type {{ type?: { preload?: () => unknown } } | null} */ (children)?.type;
  if (typeof type?.preload === "function") type.preload();
}
