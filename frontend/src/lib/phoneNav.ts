// #9465 · Kontakten phone_nav_9465 (off | admin | beta | on) for telefonens navigation,
// trin 1: fem knapper i bunden, ingen topbjælke og en menu, der åbner nedefra
// med alle punkter fra computeren. Seedes off; slukket er telefonen som før.
//
// Filen importerer bevidst intet: Layout ligger i hovedpakken.

export const PHONE_NAV_FLAG_KEY = "phone_nav_9465";

/** Er den nye navigation tændt for denne spiller? Alt andet end beta og on = off. */
export function isPhoneNavOn(stage: string | null | undefined): boolean {
  return stage === "beta" || stage === "on";
}

// #9156: kontaktens svar hentes asynkront. Uden et husket svar ville den gamle
// topbjælke og bundmenu blive tegnet først og derefter skiftet ud, så siden
// hoppede. Samme greb som sentence_case_8725, men et slukket svar efterlader
// intet på enheden. Svaret gælder kun den spiller, der fik det: en gæst eller en
// anden konto på samme telefon arver det ikke.
export const PHONE_NAV_CACHE_KEY = "cz_phone_nav_9465";

export function readCachedPhoneNav(viewerId: string | undefined, storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    return Boolean(viewerId) && store?.getItem(PHONE_NAV_CACHE_KEY) === viewerId;
  } catch {
    return false;
  }
}

export function writeCachedPhoneNav(on: boolean, viewerId: string | undefined, storage?: Pick<Storage, "setItem" | "removeItem"> | null): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    if (on && viewerId) store?.setItem(PHONE_NAV_CACHE_KEY, viewerId);
    else store?.removeItem(PHONE_NAV_CACHE_KEY);
  } catch {
    // Kun en bekvemmelighed: uden lager skifter navigationen, når svaret kommer.
  }
}

/** Når stadierne er hentet, afgør de; før det (og ved fejl) bruges det huskede svar. */
export function resolvePhoneNav(stages: Record<string, string> | null | undefined, cached: boolean): boolean {
  if (!stages || Object.keys(stages).length === 0) return cached;
  return isPhoneNavOn(stages[PHONE_NAV_FLAG_KEY]);
}

/** Siderne på de fire første knapper i bunden. Den femte er Menu. */
export const PHONE_NAV_ROUTES = ["/dashboard", "/notifications", "/team", "/planning"] as const;

/** Ejer 22/12: menuen åbner med Klubhus og Marked foldet ud, plus den gruppe man er i. */
export function groupsOpenAtStart(activeKey: string | null | undefined): Record<string, boolean> {
  return { klubhus: true, marked: true, ...(activeKey ? { [activeKey]: true } : {}) };
}

/** Bundmenuens højde til flader, der kun flytter sig, mens den nye navigation er tændt. */
export const PHONE_NAV_CLEARANCE_VAR = "--cz-phone-nav-clearance";

/** Fra denne bredde bruges computerens menu. Samme mål som Tailwinds `md`, i rem, så CSS og JS altid er enige. */
export const DESKTOP_NAV_QUERY = "(min-width: 48rem)";

// Telefonens bundstreg: env(safe-area-inset-bottom) er 0, medmindre siden selv
// tegner helt ud til kanten (viewport-fit=cover). Det sættes kun, mens den nye
// navigation er tændt og telefonen holdes på højkant, så slukket er uændret, og
// indholdet på en vandret telefon ikke kommer ind under kameraudskæringen.
export const EDGE_TO_EDGE_QUERY = "(width < 48rem) and (orientation: portrait)";
const VIEWPORT_FIT = /,?\s*viewport-fit=[a-z]+/i;

export function viewportContent(content: string, edgeToEdge: boolean): string {
  const base = content.replace(VIEWPORT_FIT, "");
  return edgeToEdge ? `${base}, viewport-fit=cover` : base;
}
