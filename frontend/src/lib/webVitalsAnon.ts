// #9020/#9079: anonym feltmåling af Core Web Vitals til PostHog.
//
// Derfor en egen afsender: PR #9035 (3/12) stoppede den gamle måling, fordi
// PostHog-SDK'et selv påhæftede konto- eller klient-id og sessions-id til
// `web_vital_measured`. Den vej er stadig lukket (posthogClient.js afviser
// eventet). Her bruges SDK'et slet ikke: hvert måletal sendes som sin egen
// lille besked direkte til PostHogs capture-endpoint gennem vores /ingest-proxy.
//
// Hvad der sendes (og intet andet):
//   metric   "LCP" | "INP" | "CLS"
//   value    LCP/INP i hele ms, CLS med 3 decimaler (dimensionsløst tal)
//   rating   web-vitals' egen "good" | "needs-improvement" | "poor"
//   route    skabelonen for den adresse, appen startede på, fx /riders/:id
//            (routeNotFound.ts: allowlist; id'er bliver :id, alt andet ukendt
//            bliver :text). Læses fra dokumentets navigation, ikke fra den
//            aktuelle adresse, så et sideskift før samtykke ikke flytter ruten.
//   shift_route (kun CLS) rute-skabelonen ved det største hop i metrikkens
//            entries. Udelades, hvis hoppet falder uden for den kendte historik.
//   device   "mobile" | "desktop" (groft: berøringsskærm eller smal skærm)
//   load     "first_load", når ruten kendes fra dokumentets navigation. Uden
//            Navigation Timing er det ukendt, om ruten er indgangssiden, og
//            så udelades feltet, og ruten er den aktuelle (kontrol 18/12).
//            "page_change" (sideskift i appen) er reserveret: web-vitals har
//            endnu ingen stabil måling af bløde sideskift.
// Hvad der IKKE sendes: spiller-, hold-, konto- eller sessions-id, URL med
// query, referrer, cookies, DOM-tekst, selectors eller attribution-strenge.
//   · distinct_id kræves af PostHogs capture-endpoint. Det er et nyt tilfældigt
//     UUID for HVER besked (ejerens valg 17/12: tilfældigt id, ingen person),
//     gemmes ingen steder, og to måletal fra samme besøg kan ikke kobles.
//   · $process_person_profile: false opretter ingen person i PostHog.
//   · $geoip_disable: true slår PostHogs land/by-opslag fra.
//   · Projektet har anonymize_ips slået til (PostHog-projektindstilling,
//     verificeret 18/12), så IP-adressen gemmes ikke.
//
// Transport (kontrol 18/12): kun fetch med keepalive, credentials "omit" og
// referrerPolicy "no-referrer". Ingen sendBeacon: den sender altid cookies
// med til samme domæne, og /ingest ligger på appens domæne.
//
// Samtykke: registreringen sker bag samme gate som web-vitals til GA4
// (analytics-ja + prod), og reporteren spørger igen ved HVER afsendelse
// (isAllowed), så en tilbagetrækning i samme fane stopper næste måletal.
import { normalizeUnknownPath } from "./routeNotFound.ts";
import { vitalRouteHistory } from "./webVitalsRouteHistory.ts";

export const ANON_VITAL_EVENT = "web_vital_sample";
export const ANON_VITAL_METRICS: readonly string[] = Object.freeze(["LCP", "INP", "CLS"]);
export const ANON_VITAL_CAPTURE_PATH = "/ingest/i/v0/e/";

type ShiftEntry = { startTime: number; value?: number };
type Metric = { name: string; value: number; rating?: string; entries?: readonly ShiftEntry[] };
type Device = "mobile" | "desktop";
type MediaWindow = { matchMedia?: (query: string) => { matches: boolean } };

export type AnonVitalPayload = {
  api_key: string;
  event: typeof ANON_VITAL_EVENT;
  distinct_id: string;
  timestamp: string;
  properties: {
    metric: string;
    value: number;
    rating: string | null;
    route: string;
    shift_route?: string;
    device: Device;
    load?: "first_load";
    $process_person_profile: false;
    $geoip_disable: true;
  };
};

/** Afrunder til det vi viser: hele ms, CLS med 3 decimaler. */
export function roundVital(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return name === "CLS" ? Math.round(value * 1000) / 1000 : Math.round(value);
}

/** Groft enhedsfelt. Ingen user agent, ingen skærmstørrelse. */
export function deviceClass(win: MediaWindow | undefined): Device {
  try {
    if (win?.matchMedia?.("(pointer: coarse)").matches) return "mobile";
    if (win?.matchMedia?.("(max-width: 767px)").matches) return "mobile";
  } catch {
    // matchMedia mangler: behandles som computer
  }
  return "desktop";
}

function largestShiftTime(entries: readonly ShiftEntry[] | undefined): number | undefined {
  let largestValue = 0;
  let startTime: number | undefined;
  for (const entry of entries ?? []) {
    if (entry.value !== undefined && Number.isFinite(entry.value) && entry.value > largestValue) {
      largestValue = entry.value;
      startTime = entry.startTime;
    }
  }
  return startTime;
}

/**
 * Bygger beskeden for ét måletal. Returnerer null for alt andet end LCP/INP/CLS
 * eller uden projektnøgle. Ren funktion; id og tidspunkt injiceres i test.
 */
export function buildAnonVitalPayload(
  metric: Metric,
  {
    apiKey,
    landingPath,
    currentPath = "/",
    device,
    uuid,
    now,
    routeHistory,
  }: {
    apiKey: string;
    landingPath: string | null;
    currentPath?: string;
    device: Device;
    uuid: string | null;
    now: Date;
    routeHistory?: Pick<typeof vitalRouteHistory, "routeAt">;
  },
): AnonVitalPayload | null {
  if (!apiKey || !uuid || !ANON_VITAL_METRICS.includes(metric?.name)) return null;
  const rating = metric.rating === "good" || metric.rating === "needs-improvement" || metric.rating === "poor" ? metric.rating : null;
  const value = roundVital(metric.name, metric.value);
  const shiftTime = metric.name === "CLS" && value > 0 ? largestShiftTime(metric.entries) : undefined;
  const shiftRoute = shiftTime === undefined ? undefined : routeHistory?.routeAt(shiftTime);
  return {
    api_key: apiKey,
    event: ANON_VITAL_EVENT,
    distinct_id: uuid,
    timestamp: now.toISOString(),
    properties: {
      metric: metric.name,
      value,
      rating,
      route: normalizeUnknownPath(landingPath ?? currentPath),
      ...(shiftRoute === undefined ? {} : { shift_route: shiftRoute }),
      device,
      ...(landingPath !== null ? { load: "first_load" as const } : {}),
      $process_person_profile: false,
      $geoip_disable: true,
    },
  };
}

export type Fetcher = (url: string, init: RequestInit) => Promise<unknown>;

/** Det eneste sæt fetch-indstillinger, der bruges: ingen cookies, ingen Referer. */
export const ANON_VITAL_FETCH_INIT: Readonly<Omit<RequestInit, "body">> = Object.freeze({
  method: "POST",
  keepalive: true,
  credentials: "omit",
  referrerPolicy: "no-referrer",
  headers: { "Content-Type": "text/plain" },
});

/**
 * Sender én besked med fetch. keepalive lader den overleve, at fanen lukkes,
 * hvor CLS og INP typisk rapporteres. Fejl sluges: målingen må aldrig vælte
 * appen.
 */
export function sendAnonVital(payload: AnonVitalPayload | null, fetcher: Fetcher | null = defaultFetcher()): boolean {
  if (!payload || !fetcher) return false;
  try {
    void Promise.resolve(fetcher(ANON_VITAL_CAPTURE_PATH, { ...ANON_VITAL_FETCH_INIT, body: JSON.stringify(payload) })).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

function defaultFetcher(): Fetcher | null {
  return typeof fetch === "function" ? (url, init) => fetch(url, init) : null;
}

type NavWindow = {
  location?: { pathname?: string };
  performance?: { getEntriesByType?: (type: string) => Array<{ name?: string }> };
};

/**
 * Stien appen startede på: dokumentets navigation (samme for hele besøget,
 * uanset senere sideskift i appen). null, når browseren ikke har Navigation
 * Timing; så er indgangssiden ukendt.
 */
export function landingPathOf(win: NavWindow | undefined): string | null {
  try {
    const entry = win?.performance?.getEntriesByType?.("navigation")?.[0];
    if (entry?.name) return new URL(entry.name).pathname || "/";
  } catch {
    // ingen Navigation Timing
  }
  return null;
}

/** Et tilfældigt UUID fra browserens kryptografi. null uden crypto.randomUUID: så sendes intet. */
function randomId(win: { crypto?: Crypto } | undefined): string | null {
  try {
    if (win?.crypto?.randomUUID) return win.crypto.randomUUID();
  } catch {
    // falder igennem
  }
  return null;
}

/**
 * Laver afsenderen, som web-vitals' eksisterende callbacks kalder. Ruten låses
 * til appens start og enheden ved oprettelsen. isAllowed spørges ved hver
 * afsendelse; et nej sender intet.
 */
export function makeAnonVitalReporter({
  apiKey,
  isAllowed,
  win = typeof window === "undefined" ? undefined : window,
  fetcher = defaultFetcher(),
  now = () => new Date(),
}: {
  apiKey: string;
  isAllowed: () => boolean;
  win?: (MediaWindow & NavWindow & { crypto?: Crypto }) | undefined;
  fetcher?: Fetcher | null;
  now?: () => Date;
}) {
  const landingPath = landingPathOf(win);
  const device = deviceClass(win);
  return (metric: Metric) => {
    let allowed: boolean;
    try {
      allowed = isAllowed();
    } catch {
      allowed = false;
    }
    if (!allowed) return false;
    const payload = buildAnonVitalPayload(metric, {
      apiKey,
      landingPath,
      currentPath: win?.location?.pathname ?? "/",
      device,
      uuid: randomId(win),
      now: now(),
      routeHistory: vitalRouteHistory,
    });
    return sendAnonVital(payload, fetcher);
  };
}
