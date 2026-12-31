// #9081: ukendte ruter sendes stille videre (til /dashboard eller /login). For at
// se HVILKE links der er doede (gamle bogmaerker, links i mails, Discord-opslag),
// logges et `route_not_found` til PostHog med et normaliseret stimoenster.
//
// Moenstret maa aldrig baere id'er eller fritekst. Allowlist, ikke blokliste:
// KUN et segment, der er et kendt rutenavn fra App.jsx, sendes ordret. Et segment
// med et tal eller et UUID bliver `:id`; alt andet bliver `:text` (ogsaa
// bogstav-slugs som /jonas-vingegaard eller et holdnavn, der kan vaere
// personhenfoerbare). Query og hash tages aldrig med. Maks 6 segmenter.
// routeNotFound.test.ts fejler, hvis App.jsx faar et nyt rutenavn, der ikke er her.

export const KNOWN_ROUTE_SEGMENTS: ReadonlySet<string> = new Set([
  "academy", "activity", "activity-feed", "admin", "attribution", "auctions", "board", "boardroom",
  "calendar", "compare", "da", "dashboard", "data", "economy", "fairplay", "feedback", "finance",
  "forum", "founder-supporter", "global-rank", "graduation", "growth", "hall-of-fame",
  "handelsbetingelser", "head-to-head", "help", "history", "klub", "login", "look", "managers", "meeting",
  "notifications", "patch-notes", "planner", "planning", "privacy-policy", "privatlivspolitik", "pro",
  "profile", "race-archive", "race-centre", "race-points", "races", "reset-password", "resultater",
  "contributions", "retention", "rider-rankings", "riders", "roadmap", "rules", "scouting", "season", "season-change", "season-end",
  "season-experience", "season-preview", "seasons", "sponsors", "sprint-metrics", "squads", "staff",
  "standings", "strategy", "success", "survey", "surveys", "system", "team", "team-setup", "teams",
  "terms", "training", "transfers", "ui", "users", "value-preview", "value-transition", "waitlist",
  "watchlist", "workbench", "youth-races",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SEGMENTS = 6;

export function normalizeUnknownPath(pathname: string): string {
  const segments = String(pathname ?? "")
    .split("?")[0]
    .split("#")[0]
    .split("/")
    .filter(Boolean);
  const shown = segments.slice(0, MAX_SEGMENTS).map((raw) => {
    let segment = raw;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      // ugyldig %-kodning: brug segmentet som det er
    }
    segment = segment.toLowerCase();
    if (KNOWN_ROUTE_SEGMENTS.has(segment)) return segment;
    if (UUID_RE.test(segment) || /\d/.test(segment)) return ":id";
    return ":text";
  });
  if (segments.length > MAX_SEGMENTS) shown.push("...");
  return "/" + shown.join("/");
}
