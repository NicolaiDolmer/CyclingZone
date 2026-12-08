// #8725 · Kontakten sentence_case_8725 (off | beta | on) for sentence case i
// kittets små labels (TASTE v2 M1). Layout har allerede viewerens stadier
// (loadFeatureFlagStages); her afgøres kun, om <html> skal bære
// data-sentence-case, som index.css' `sentence:`-variant læser.
//
// Fail-safe: ukendt stadie, fejlet kald eller manglende svar = off, så siden
// ser ud som i dag.

export const SENTENCE_CASE_FLAG_KEY = "sentence_case_8725";
export const SENTENCE_CASE_ATTR = "data-sentence-case";

/** Er sentence case tændt for denne viewer? Beta-testere og "on" for alle. */
export function isSentenceCaseOn(stage: string | null | undefined): boolean {
  return stage === "beta" || stage === "on";
}

/** Sætter eller fjerner attributten på roden. Ren bortset fra DOM-skrivningen. */
export function applySentenceCase(on: boolean, root: Element | null | undefined = globalThis.document?.documentElement): void {
  if (!root) return;
  if (on) root.setAttribute(SENTENCE_CASE_ATTR, "");
  else root.removeAttribute(SENTENCE_CASE_ATTR);
}

// #9156/#9153 · Menuen hoppede ved indlæsning på beta: kontaktens stadie hentes
// asynkront, så den gamle menu blev tegnet først og skiftet ud med den nye et
// øjeblik efter. Det sidst kendte svar huskes derfor på enheden og bruges, indtil
// det friske svar er hentet. Et fejlet kald ændrer ikke det huskede svar, så en
// beta-tester ikke ser menuen skifte frem og tilbage ved et netværkshikke.
export const SENTENCE_CASE_CACHE_KEY = "cz_sentence_case_8725";

function defaultStorage(): Storage | undefined {
  return globalThis.localStorage;
}

/** Sidst kendte svar for denne enhed; intet husket (eller blokeret lager) = off. */
export function readCachedSentenceCase(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    return store?.getItem(SENTENCE_CASE_CACHE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeCachedSentenceCase(on: boolean, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    const store = storage === undefined ? defaultStorage() : storage;
    store?.setItem(SENTENCE_CASE_CACHE_KEY, on ? "1" : "0");
  } catch {
    // Kun en bekvemmelighed: uden lager hopper menuen blot som før.
  }
}

/**
 * Er sentence case tændt nu? Når stadierne er hentet, afgør de (fail-safe: et
 * svar uden nøglen = off). Før det, og når hentningen fejlede (loaderen giver så
 * et tomt objekt), bruges enhedens sidst kendte svar.
 */
export function resolveSentenceCase(stages: Record<string, string> | null | undefined, cached: boolean): boolean {
  if (!stages || Object.keys(stages).length === 0) return cached;
  return isSentenceCaseOn(stages[SENTENCE_CASE_FLAG_KEY]);
}
