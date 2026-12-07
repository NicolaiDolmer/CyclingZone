// #9081: ukendte ruter sendes stille videre (til /dashboard eller /login). For at
// se HVILKE links der er doede (gamle bogmaerker, links i mails, Discord-opslag),
// logges et `route_not_found` til PostHog med et normaliseret stimoenster.
//
// Moenstret maa aldrig baere id'er eller fritekst: et segment med et tal eller et
// UUID bliver til `:id`, et segment med andre tegn end a-z, _, . og - (eller over
// 32 tegn) bliver til `:text`. Query og hash tages aldrig med. Maks 6 segmenter.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SEGMENTS = 6;
const MAX_SEGMENT_LENGTH = 32;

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
    if (UUID_RE.test(segment) || /\d/.test(segment)) return ":id";
    if (segment.length > MAX_SEGMENT_LENGTH || !/^[a-z_.-]+$/.test(segment)) return ":text";
    return segment;
  });
  if (segments.length > MAX_SEGMENTS) shown.push("...");
  return "/" + shown.join("/");
}
