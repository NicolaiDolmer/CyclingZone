// #9447 (ejer 22/12, fælles valg 8) · Kontakten titles_tabcounts_9447 (off | beta | on):
// sidens titel er samme ord som i menuen. Slukket = siderne står som før.
//
// Ejer 25/12: Dashboard beholder holdnavnet som titel, og fanerne beholder deres
// antal. Kontaktens navn er fra før det valg; den styrer kun titlerne.
//
// Filen importerer bevidst intet bibliotek, så den kan testes uden browser.

export const TITLES_TABCOUNTS_FLAG_KEY = "titles_tabcounts_9447";

export type MenuEntry = {
  /** Menupunktets nøgle under common:nav.item. */
  key: string;
  /** Den gamle titel bærer oplysning (holdnavn, sæsonnummer) og flytter til undertitlen. */
  keepTitle: boolean;
};

// Kun menuens egne ruter. Sider for en bestemt rytter, et hold eller et løb
// beholder deres navn. Dashboard, Bestyrelse, Økonomi, Løbscenter og holdprofilen er ikke med.
const MENU_ROUTES: Record<string, string> = {
  "/notifications": "notifications",
  "/forum": "forum",
  "/team": "team",
  "/squads/u23": "u23Team",
  "/squads/junior": "juniorTeam",
  "/training": "training",
  "/academy": "academy",
  "/sponsors": "sponsors",
  "/klub": "klub",
  "/planning": "planning",
  "/planning/workbench": "planning",
  "/riders": "riders",
  "/auctions": "auctions",
  "/transfers": "transfers",
  "/watchlist": "watchlist",
  "/scouting": "scouting",
  "/resultater": "results",
  "/standings": "rankings",
  "/seasons": "seasons",
  "/profile": "profile",
  "/pro": "pro",
  "/pro/success": "pro",
  "/help": "help",
  "/rules": "rules",
  "/patch-notes": "patchNotes",
  "/roadmap": "roadmap",
};

const KEEP_TITLE_KEYS = new Set(["team", "u23Team", "juniorTeam", "seasons"]);

export function menuEntryFor(pathname: string, search = ""): MenuEntry | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  let key = /^\/seasons\/[^/]+$/.test(path) ? "seasons" : MENU_ROUTES[path];
  if (!key) return null;
  if (key === "transfers" && new URLSearchParams(search).get("tab") === "market") key = "transferList";
  return { key, keepTitle: KEEP_TITLE_KEYS.has(key) };
}
