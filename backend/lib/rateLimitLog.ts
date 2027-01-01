/**
 * Fælles log for alle afviste kald (429), #9369.
 *
 * Før loggede kun én af grænserne, så de fleste afvisninger var usynlige. Nu samles de pr. minut til én
 * linje pr. grænse, metode og rutemønster: `[rate-limit] 429 market-write POST /api/transfers count='7'`.
 * Citationstegnene er med vilje: railway-log-watch fjerner tekst i citationstegn, så samme rute giver
 * samme fejltype uanset antal. Vagten lægger tallene sammen, så tærsklen gælder afviste kald, ikke linjer.
 *
 * Linjen må aldrig indeholde token, IP, bruger-id eller et rigtigt id fra stien. Derfor skrives kun ord,
 * der findes i en registreret rute. Alt andet bliver til `:id`, og en helt ukendt sti til `unmatched`.
 */
type RouteLayer = { route?: { path?: unknown }; handle?: { stack?: RouteLayer[] } };
type LimitedRequest = {
  method: string;
  originalUrl?: string;
  baseUrl?: string;
  route?: { path?: unknown };
};

const WINDOW_MS = 60_000;
const MAX_LINES = 50;
const OTHER = "other";

/** Ord fra router.use("/…")-monteringer; Express gemmer dem ikke læsbart. Prøven vogter, at listen er fuld. */
export const MOUNT_WORDS = [
  "api", "admin", "rankings", "feature-flags", "academy", "v2", "season-change", "push", "me", "spoiler-shield",
  "training", "programs", "day-overrides", "train-now", "youth-race-opt-out", "youth-seat", "saved-lineup", "never-pick", "groups", "fatigue-rules", "roadmap",
  "sale-escrows", "season", "comeback", "board", "verdict", "public", "stage-route", "team-name", "billing", "alunta-webhook",
  "email", "resend-webhook", "teams",
];
const words = new Set<string>(MOUNT_WORDS);
const counts = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;

function addWords(path: unknown) {
  if (typeof path !== "string") return;
  for (const segment of path.split("/")) if (/^[a-z0-9][a-z0-9-]*$/i.test(segment)) words.add(segment.toLowerCase());
}

/** Lærer de faste ord i alle ruter på en Express-router, også indlejrede routere. */
export function learnRouteWords(router: { stack?: RouteLayer[] }) {
  for (const layer of router.stack ?? []) {
    if (layer.route) addWords(layer.route.path);
    else if (layer.handle?.stack) learnRouteWords(layer.handle);
  }
}

export function routePattern(req: LimitedRequest): string {
  // Grænser på selve ruten kender mønsteret præcist.
  if (typeof req.route?.path === "string") return `${req.baseUrl ?? ""}${req.route.path}`.slice(0, 80);
  const segments = String(req.originalUrl ?? "").split("?")[0].toLowerCase().split("/").filter(Boolean);
  const first = segments[0] === "api" ? segments[1] : segments[0];
  if (!first || !words.has(first) || segments.length > 8) return "unmatched";
  return `/${segments.map((segment) => (words.has(segment) ? segment : ":id")).join("/")}`.slice(0, 80);
}

export function flushRateLimitLog() {
  if (timer) clearTimeout(timer);
  timer = null;
  const lines = [...counts];
  counts.clear();
  for (const [key, count] of lines) console.warn(`[rate-limit] 429 ${key} count='${count}'`);
}

export function logRateLimited(limiter: string, req: LimitedRequest) {
  // Metoden kommer fra klienten; Node slipper kun kendte HTTP-metoder igennem.
  const key = `${limiter} ${req.method} ${routePattern(req)}`;
  const slot = counts.has(key) || counts.size < MAX_LINES ? key : `${OTHER} ${OTHER} ${OTHER}`;
  counts.set(slot, (counts.get(slot) ?? 0) + 1);
  if (!timer) {
    timer = setTimeout(() => flushRateLimitLog(), WINDOW_MS);
    timer.unref();
  }
}
