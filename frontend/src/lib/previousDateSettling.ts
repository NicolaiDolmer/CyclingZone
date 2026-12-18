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

/** Meld afvisningen til striben. Uden window (SSR, node-tests) sker intet. */
export function announcePreviousDateSettling(target: EventTarget | undefined = globalThis.window): void {
  if (!target || typeof target.dispatchEvent !== "function") return;
  try { target.dispatchEvent(new Event(PREVIOUS_DATE_SETTLING_EVENT)); } catch { /* ingen Event-konstruktør */ }
}
