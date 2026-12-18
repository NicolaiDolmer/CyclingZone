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
//   route    sidens skabelon ved indlæsningen, fx /riders/:id (routeNotFound.ts:
//            allowlist; id'er bliver :id, alt andet ukendt bliver :text)
//   device   "mobile" | "desktop" (groft: berøringsskærm eller smal skærm)
//   load     "first_load" (sidens første indlæsning). "page_change" (sideskift
//            inde i appen) er reserveret: web-vitals har endnu ingen stabil
//            måling af bløde sideskift, så den værdi sendes ikke i dag.
// Hvad der IKKE sendes: spiller-, hold-, konto- eller sessions-id, URL med
// query, referrer, DOM-tekst, selectors eller attribution-strenge.
//   · distinct_id er et nyt tilfældigt UUID for HVER besked, så to måletal
//     fra samme sidebesøg ikke kan kobles sammen.
//   · $process_person_profile: false opretter ingen person i PostHog.
//   · $geoip_disable: true slår PostHogs land/by-opslag fra.
//   · Projektet har anonymize_ips slået til (PostHog-projektindstilling,
//     verificeret 18/12), så IP-adressen gemmes ikke.
//
// Samtykke: samme gate som web-vitals til GA4 (analytics-ja + prod), se
// webVitalsIntegration.jsx. Målingen gælder sidens første indlæsning:
// LCP, INP og CLS knyttes til den rute, siden blev åbnet på.
import { normalizeUnknownPath } from "./routeNotFound.ts";

export const ANON_VITAL_EVENT = "web_vital_sample";
export const ANON_VITAL_METRICS: readonly string[] = Object.freeze(["LCP", "INP", "CLS"]);
export const ANON_VITAL_CAPTURE_PATH = "/ingest/i/v0/e/";

type Metric = { name: string; value: number; rating?: string };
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
    device: Device;
    load: "first_load";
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

/**
 * Bygger beskeden for ét måletal. Returnerer null for alt andet end LCP/INP/CLS
 * eller uden projektnøgle. Ren funktion; id og tidspunkt injiceres i test.
 */
export function buildAnonVitalPayload(
  metric: Metric,
  { apiKey, landingPath, device, uuid, now }: { apiKey: string; landingPath: string; device: Device; uuid: string; now: Date },
): AnonVitalPayload | null {
  if (!apiKey || !ANON_VITAL_METRICS.includes(metric?.name)) return null;
  const rating = metric.rating === "good" || metric.rating === "needs-improvement" || metric.rating === "poor" ? metric.rating : null;
  return {
    api_key: apiKey,
    event: ANON_VITAL_EVENT,
    distinct_id: uuid,
    timestamp: now.toISOString(),
    properties: {
      metric: metric.name,
      value: roundVital(metric.name, metric.value),
      rating,
      route: normalizeUnknownPath(landingPath),
      device,
      load: "first_load",
      $process_person_profile: false,
      $geoip_disable: true,
    },
  };
}

type Transport = {
  sendBeacon?: (url: string, data: Blob) => boolean;
  fetch?: (url: string, init: RequestInit) => Promise<unknown>;
};

/**
 * Sender med sendBeacon (overlever at fanen lukkes, hvor CLS og INP typisk
 * rapporteres) og fetch keepalive som reserve. Ingen cookies. Fejl sluges:
 * målingen må aldrig vælte appen.
 */
export function sendAnonVital(payload: AnonVitalPayload | null, transport: Transport = defaultTransport()): boolean {
  if (!payload) return false;
  const body = JSON.stringify(payload);
  try {
    if (transport.sendBeacon?.(ANON_VITAL_CAPTURE_PATH, new Blob([body], { type: "text/plain" }))) return true;
  } catch {
    // falder igennem til fetch
  }
  try {
    if (!transport.fetch) return false;
    void transport
      .fetch(ANON_VITAL_CAPTURE_PATH, { method: "POST", body, keepalive: true, credentials: "omit", headers: { "Content-Type": "text/plain" } })
      .catch(() => {});
    return true;
  } catch {
    return false;
  }
}

function defaultTransport(): Transport {
  if (typeof navigator === "undefined") return {};
  return {
    sendBeacon: navigator.sendBeacon ? (url, data) => navigator.sendBeacon(url, data) : undefined,
    fetch: typeof fetch === "function" ? (url, init) => fetch(url, init) : undefined,
  };
}

function randomId(win: { crypto?: Crypto } | undefined): string {
  try {
    if (win?.crypto?.randomUUID) return win.crypto.randomUUID();
  } catch {
    // falder igennem
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Laver afsenderen til web-vitals' callbacks. Ruten og enheden låses ved indlæsningen. */
export function makeAnonVitalReporter({
  apiKey,
  win = typeof window === "undefined" ? undefined : window,
  transport,
}: { apiKey: string; win?: (MediaWindow & { location?: { pathname?: string }; crypto?: Crypto }) | undefined; transport?: Transport }) {
  const landingPath = win?.location?.pathname ?? "/";
  const device = deviceClass(win);
  return (metric: Metric) => {
    const payload = buildAnonVitalPayload(metric, { apiKey, landingPath, device, uuid: randomId(win), now: new Date() });
    sendAnonVital(payload, transport ?? defaultTransport());
  };
}
