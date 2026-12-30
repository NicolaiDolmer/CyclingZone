// Når en side forlades, kører dens kode videre et øjeblik. I Safari er `window` da
// allerede den nye sides vindue. Uden de to tjek her kan den gamle side få den nye
// til at genindlæse sig selv, begge veje:
//   - den gamle sides fejl når frem til den nye sides lyttere (isFromAnotherPage)
//   - den gamle sides egen genindlæsning rammer den nye side (createPageGoneCheck)

/**
 * Er hændelsen beviseligt lavet af en anden sides kode? Hver side har sit eget sæt
 * indbyggede klasser, også sin egen `Function`. Er vi i tvivl, er svaret nej, og så
 * bliver siden reddet som altid.
 */
export function isFromAnotherPage(event: unknown): boolean {
  try {
    // Først, så en udvidelse, der har erstattet `Function`, ikke gør sidens egen fejl fremmed.
    if (event instanceof Event) return false;
    const type = (event as { constructor?: unknown } | null)?.constructor;
    if (typeof type !== "function") return false;
    const maker: unknown = type.constructor;
    // `Function` er sin egen klasse. Det skiller den fra alt andet, der kunne stå her.
    return typeof maker === "function" && maker.constructor === maker && maker !== Function;
  } catch {
    return false;
  }
}

/**
 * Skal kaldes, mens siden selv er fremme. Svaret bliver ja, når `window` hører til en
 * anden side. Hentes siden frem fra browserens hukommelse, er svaret nej igen.
 */
export function createPageGoneCheck(win: { document?: unknown } | undefined): () => boolean {
  const ownDocument = win?.document;
  if (!win || !ownDocument) return () => false;
  return () => {
    try {
      return win.document !== ownDocument;
    } catch {
      // Den nye side ligger på en anden adresse og må ikke læses herfra.
      return true;
    }
  };
}

export const isPageGone = createPageGoneCheck(typeof window === "undefined" ? undefined : window);
