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

/** Én egen fejlbesked for ét gem: null, hvis netop dette kald blev afvist af denne grund. */
export function unlessSettling<T>(result: unknown, value: T): T | null {
  return isPreviousDateSettlingError(result) ? null : value;
}

/** Flere gem i én handling: egen fejlbesked, hvis mindst ét gem fejlede af en anden grund. */
export function showsOwnSaveError(failures: readonly unknown[]): boolean {
  return failures.some((failure) => !isPreviousDateSettlingError(failure));
}

/** Et apiFetch-svar som gem-resultat, så kalderen kan se sin egen fejlkode. */
export function saveResultOf(res: { ok: boolean; data?: unknown }): { ok: boolean; error?: string } {
  if (res.ok) return { ok: true };
  const body = res.data && typeof res.data === "object" ? res.data as { errorCode?: unknown; error?: unknown } : {};
  const code = body.errorCode ?? body.error;
  return { ok: false, error: typeof code === "string" ? code : "failed" };
}

/** Meld afvisningen til striben. Uden window (SSR, node-tests) sker intet. */
export function announcePreviousDateSettling(target: EventTarget | undefined = globalThis.window): void {
  if (!target || typeof target.dispatchEvent !== "function") return;
  try { target.dispatchEvent(new Event(PREVIOUS_DATE_SETTLING_EVENT)); } catch { /* ingen Event-konstruktør */ }
}
