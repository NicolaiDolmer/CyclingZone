// #9435 (ejer 18/12, valg A + "Én besked øverst"): mellem 24.00 og holdets lukning af
// gårsdagen afviser backend et gem med 409 `previous_date_settling`. I stedet for at hver
// gem-flade skal kende koden, melder apiFetch det her, og ÉN stribe øverst i <main>
// (PreviousDateSettlingNotice) forklarer det. Det gælder alle gem, også fremtidige.

export const PREVIOUS_DATE_SETTLING = "previous_date_settling";
export const PREVIOUS_DATE_SETTLING_EVENT = "cz:previous-date-settling";

/** Er dette svar en afvisning, fordi holdets gårsdag stadig tælles op? */
export function isPreviousDateSettlingResponse(status: number, data: unknown): boolean {
  if (status !== 409 || !data || typeof data !== "object") return false;
  const body = data as { errorCode?: unknown; error?: unknown };
  return body.errorCode === PREVIOUS_DATE_SETTLING || body.error === PREVIOUS_DATE_SETTLING;
}

/**
 * "Én besked øverst": er en gem-fejl netop denne afvisning, viser fladen ingen egen besked;
 * striben siger det. Tager koden selv eller et resultat med `error`.
 */
export function isPreviousDateSettlingError(value: unknown): boolean {
  if (value === PREVIOUS_DATE_SETTLING) return true;
  return !!value && typeof value === "object" && (value as { error?: unknown }).error === PREVIOUS_DATE_SETTLING;
}

// Gem-flader, der kun får true/false tilbage, kan ikke se koden. De tager et mærke før gem
// og spørger bagefter, om en afvisning er meldt siden. Tælleren stiger kun i apiFetch.
let settlingRefusals = 0;

/** Mærket før et gem: antal afvisninger meldt indtil nu. */
export function settlingRefusalMark(): number {
  return settlingRefusals;
}

/** Er en afvisning meldt efter mærket? Så viser fladen ingen egen fejlbesked. */
export function refusedForSettlingSince(mark: number): boolean {
  return settlingRefusals > mark;
}

/**
 * Til en gem-handling: tag mærket ved start, og send hver egen fejlbesked gennem den
 * returnerede funktion. Blev gemmet afvist af denne grund, bliver beskeden til null.
 */
export function settlingGuard(): <T>(value: T) => T | null {
  const mark = settlingRefusalMark();
  return (value) => (refusedForSettlingSince(mark) ? null : value);
}

/** Meld afvisningen til striben. Uden window (SSR, node-tests) sker kun optællingen. */
export function announcePreviousDateSettling(target: EventTarget | undefined = globalThis.window): void {
  settlingRefusals += 1;
  if (!target || typeof target.dispatchEvent !== "function") return;
  try { target.dispatchEvent(new Event(PREVIOUS_DATE_SETTLING_EVENT)); } catch { /* ingen Event-konstruktør */ }
}
