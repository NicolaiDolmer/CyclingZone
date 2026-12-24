// #9447 (ejer 22/12, fælles valg 6 og 8) · Kontakten titles_tabcounts_9447 (off | beta | on):
// sidens titel er samme ord som i menuen, og en fane viser kun et tal, når noget
// venter på spilleren (eller der er et loft). Slukket = siderne står som før.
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
// beholder deres navn. Bestyrelse, Økonomi, Løbscenter og holdprofilen er ikke med.
const MENU_ROUTES: Record<string, string> = {
  "/dashboard": "dashboard",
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

const KEEP_TITLE_KEYS = new Set(["dashboard", "team", "u23Team", "juniorTeam", "seasons"]);

export function menuEntryFor(pathname: string, search = ""): MenuEntry | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  let key = /^\/seasons\/[^/]+$/.test(path) ? "seasons" : MENU_ROUTES[path];
  if (!key) return null;
  if (key === "transfers" && new URLSearchParams(search).get("tab") === "market") key = "transferList";
  return { key, keepTitle: KEEP_TITLE_KEYS.has(key) };
}

/** "Alle (11)" -> "Alle". Fjerner kun et afsluttende tal i parentes. */
export function stripTabCount(label: string): string {
  return label.replace(/\s*\(\s*\d[\d.,/\s]*\)\s*$/, "");
}
